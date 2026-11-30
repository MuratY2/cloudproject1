import type { StorageBucketResult } from '../../domain/finding.js';
import { supabaseRequest } from './http.js';

/**
 * Probe Supabase Storage buckets for anonymous listing. A bucket that lets the
 * anon role list its objects is a common real leak (uploaded files, user media,
 * exports). Read-only: we POST the list endpoint (its only verb) and read back
 * object names, nothing else. Bucket names come from the app's own
 * storage.from('…') calls plus a small common-name seed.
 */

const COMMON_BUCKETS: readonly string[] = [
  'avatars',
  'public',
  'images',
  'uploads',
  'files',
  'media',
  'documents',
  'attachments',
  'photos',
  'assets',
  'profile-pictures',
  'thumbnails',
];

const LIST_LIMIT = 100;

export async function probeStorageBuckets(
  restUrl: string,
  anonKey: string,
  discovered: readonly string[],
  seedCommon: boolean,
): Promise<StorageBucketResult[]> {
  const origin = restUrl.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
  const names = dedupe([...discovered, ...(seedCommon ? COMMON_BUCKETS : [])]);
  const results: StorageBucketResult[] = [];

  // Bounded, modest concurrency.
  const queue = [...names];
  const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (;;) {
      const bucket = queue.shift();
      if (!bucket) break;
      const r = await probeBucket(origin, anonKey, bucket);
      if (r) results.push(r);
    }
  });
  await Promise.all(workers);
  results.sort((a, b) => a.bucket.localeCompare(b.bucket));
  return results;
}

async function probeBucket(origin: string, anonKey: string, bucket: string): Promise<StorageBucketResult | null> {
  const url = `${origin}/storage/v1/object/list/${encodeURIComponent(bucket)}`;
  const body = JSON.stringify({ prefix: '', limit: LIST_LIMIT, offset: 0, sortBy: { column: 'name', order: 'asc' } });
  const response = await supabaseRequest(url, { anonKey, method: 'POST', body });
  const outcome = (status: StorageBucketResult['status'], detail: string): StorageBucketResult => ({
    bucket, status, anonListable: status === 'denied' ? false : null,
    objectCount: status === 'no-visible-objects' ? 0 : null, sampleNames: [], severity: 'info', detail, suggestedFix: '',
  });
  if (!response.ok) return outcome('unknown', response.error.detail);

  const { status, bodyText } = response.value;
  if (status === 404 || (status === 400 && /bucket not found/i.test(bodyText))) return outcome('not-found', 'Bucket not found in the anonymous API; no access conclusion.');
  if (status === 401 || status === 403) return outcome('unknown', `HTTP ${status}: authentication or authorization failed; listing is unverified.`);
  if (status < 200 || status >= 300) return outcome('unknown', `Listing returned HTTP ${status}; access is unverified.`);

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return outcome('unknown', 'Listing returned invalid JSON.');
  }
  if (!Array.isArray(parsed)) return outcome('unknown', 'Listing did not return an object array.');

  // A non-existent, empty, or RLS-filtered bucket all return HTTP 200 with [].
  // Only actual objects returned prove the bucket is anonymously listable.
  const objects = parsed as Array<{ name?: unknown; id?: unknown }>;
  const names = objects.map((o) => (o && typeof o === 'object' && typeof o.name === 'string' ? o.name : '')).filter(Boolean);
  if (names.length === 0) return outcome(parsed.length ? 'unknown' : 'no-visible-objects',
    parsed.length ? 'Listing entries lacked object names.' : 'No objects visible at the bucket root. It may be empty or filtered; nested prefixes were not checked.');

  const count = names.length;
  return {
    bucket,
    status: 'listable',
    anonListable: true,
    objectCount: count,
    sampleNames: names.slice(0, 8),
    severity: 'info',
    detail: `The anonymous role listed ${count}${count >= LIST_LIMIT ? '+' : ''} root entries. Intended public access is unverified; names alone do not establish sensitive contents. Contents were not downloaded.`,
    suggestedFix: buildBucketFix(bucket),
  };
}

function buildBucketFix(bucket: string): string {
  const literal = bucket.replace(/'/g, "''");
  const policy = `${bucket}_read_own`.replace(/"/g, '""');
  return [
    `-- Lock down Storage bucket "${bucket}" (review before applying)`,
    `-- 1. Make the bucket private (Dashboard → Storage → ${bucket} → make private),`,
    `--    or remove the policy that grants the anon role SELECT on storage.objects.`,
    `-- 2. Example: restrict reads to the object owner.`,
    `-- CREATE POLICY "${policy}"`,
    `--   ON storage.objects FOR SELECT TO authenticated`,
    `--   USING ( bucket_id = '${literal}' AND owner_id = (SELECT auth.uid())::text );`,
    `-- Verify owner_id and its type for your Storage schema before using this example.`,
    `-- Ensure no policy grants SELECT on bucket '${bucket}' to the anon role.`,
  ].join('\n');
}

function dedupe(names: readonly string[]): string[] {
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))];
}
