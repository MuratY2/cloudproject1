import type { WebFinding } from '../../domain/finding.js';
import { fetchDocument } from '../../net/fetch.js';

/**
 * Google Cloud Storage anonymous-exposure check (read-only, no credentials).
 *
 * A GCS bucket that grants `storage.objects.list` to `allUsers` /
 * `allAuthenticatedUsers` lets anyone enumerate every object name over the
 * public JSON API — a common real leak for Firebase/GCP apps, because the
 * default bucket name is derivable from the public `firebaseConfig`
 * (`<projectId>.appspot.com` / `<projectId>.firebasestorage.app`).
 *
 * We only issue a bounded GET to the documented list endpoint and read object
 * names back. Contents are never downloaded, and no credential is used. A 200
 * to an anonymous list request means anonymous listing is enabled regardless of
 * whether objects are returned; 403 means the bucket exists but listing is
 * denied (public objects at known paths are still possible); 404 means no such
 * bucket.
 */

const STORAGE_ORIGIN = 'https://storage.googleapis.com';
const MAX_BUCKETS = 12;
const LIST_MAX = 10;

export interface GcsScanResult {
  readonly findings: readonly WebFinding[];
  readonly notes: readonly string[];
  readonly checked: number;
}

// Conservative GCS bucket-name validation: lowercase letters, digits, dots,
// hyphens and underscores; 3–222 chars; starts/ends alphanumeric; not an IP.
const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
function validBucket(name: string): boolean {
  return BUCKET_RE.test(name) && !/\.\./.test(name) && !/^\d+\.\d+\.\d+\.\d+$/.test(name);
}

function cleanBucket(raw: string): string {
  return raw.trim().replace(/^gs:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
}

/** Derive candidate bucket names from the app's public Firebase config and any referenced bucket URLs. */
export function deriveGcsBuckets(documents: readonly { readonly text: string }[]): string[] {
  const found = new Set<string>();
  const add = (raw: string | undefined | null) => { if (raw) { const b = cleanBucket(raw); if (validBucket(b)) found.add(b); } };
  for (const { text } of documents) {
    for (const m of text.matchAll(/storageBucket["']?\s*:\s*["']([^"']+)["']/g)) add(m[1]);
    for (const m of text.matchAll(/projectId["']?\s*:\s*["']([a-z0-9-]+)["']/g)) { add(m[1] + '.appspot.com'); add(m[1] + '.firebasestorage.app'); }
    for (const m of text.matchAll(/firebasestorage\.googleapis\.com\/v0\/b\/([a-z0-9._-]+)/gi)) add(m[1]);
    for (const m of text.matchAll(/storage\.googleapis\.com\/storage\/v1\/b\/([a-z0-9._-]+)/gi)) add(m[1]);
    for (const m of text.matchAll(/storage\.googleapis\.com\/([a-z0-9._-]+)\//gi)) add(m[1]);
    for (const m of text.matchAll(/([a-z0-9][a-z0-9._-]+)\.storage\.googleapis\.com/gi)) add(m[1]);
  }
  return [...found].slice(0, MAX_BUCKETS);
}

export async function probeGcsBuckets(buckets: readonly string[], options: { storageOrigin?: string } = {}): Promise<GcsScanResult> {
  const origin = (options.storageOrigin ?? STORAGE_ORIGIN).replace(/\/+$/, '');
  const names = [...new Set(buckets.map(cleanBucket))].filter(validBucket).slice(0, MAX_BUCKETS);
  const findings: WebFinding[] = [];
  const existsDenied: string[] = [];
  const queue = [...names];
  const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
    for (;;) {
      const bucket = queue.shift();
      if (!bucket) break;
      const finding = await probeBucket(origin, bucket, existsDenied);
      if (finding) findings.push(finding);
    }
  });
  await Promise.all(workers);
  findings.sort((a, b) => a.title.localeCompare(b.title));
  const notes: string[] = [];
  if (existsDenied.length) notes.push(
    `${existsDenied.length} Google Cloud Storage bucket(s) exist but denied anonymous listing: ${existsDenied.sort().join(', ')}. ` +
    'Public objects at known paths may still be reachable; a denied listing is not proof of privacy.');
  return { findings, notes, checked: names.length };
}

async function probeBucket(origin: string, bucket: string, existsDenied: string[]): Promise<WebFinding | null> {
  const url = `${origin}/storage/v1/b/${encodeURIComponent(bucket)}/o?maxResults=${LIST_MAX}&projection=noAcl`;
  const response = await fetchDocument(url, { timeoutMs: 10_000, maxBytes: 256_000,
    init: { redirect: 'manual', headers: { accept: 'application/json' } } });
  if (!response.ok) return null;
  const { status, bodyText } = response.value;
  if (status === 404) return null;
  if (status === 401 || status === 403) { existsDenied.push(bucket); return null; }
  if (status < 200 || status >= 300) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(bodyText); } catch { return null; }
  if (!parsed || typeof parsed !== 'object' || (parsed as Record<string, unknown>)['kind'] !== 'storage#objects') return null;
  const items = Array.isArray((parsed as Record<string, unknown>)['items']) ? (parsed as { items: unknown[] }).items : [];
  const sampleNames = items.map(o => o && typeof o === 'object' && typeof (o as Record<string, unknown>)['name'] === 'string'
    ? (o as { name: string }).name : '').filter(Boolean).slice(0, 8);
  const id = `gcp-storage:${bucket}`;
  if (sampleNames.length) return {
    id, fingerprint: id, severity: 'high', category: 'gcp-storage', status: 'observation', confidence: 'high', disposition: 'needs-verification',
    title: `Public Cloud Storage bucket: ${bucket}`,
    summary: 'Anyone can list this Google Cloud Storage bucket anonymously. Public intent is unverified; object names alone do not establish sensitive contents.',
    evidence: `GET /storage/v1/b/${bucket}/o → HTTP 200 (storage#objects). Sample object names: ${sampleNames.join(', ')}. Contents were not downloaded.`,
    recommendation: 'If this bucket should be private, remove the allUsers/allAuthenticatedUsers Storage IAM binding (or enable uniform bucket-level access and lock the policy). Review any intentionally public assets separately.',
  };
  return {
    id, fingerprint: id, severity: 'medium', category: 'gcp-storage', status: 'observation', confidence: 'medium', disposition: 'needs-verification',
    title: `Cloud Storage bucket allows anonymous listing: ${bucket}`,
    summary: 'This bucket returned a successful anonymous object listing with no objects visible now. Anonymous listing is enabled; the bucket may be empty or filtered.',
    evidence: `GET /storage/v1/b/${bucket}/o → HTTP 200 (storage#objects) with no items returned.`,
    recommendation: 'Confirm whether anonymous listing is intended. If not, remove the allUsers listing permission on the bucket.',
  };
}
