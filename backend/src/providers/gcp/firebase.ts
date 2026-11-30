import type { WebFinding } from '../../domain/finding.js';
import { fetchDocument } from '../../net/fetch.js';

/**
 * Firebase anonymous-exposure checks (read-only, no owner credentials).
 *
 * Firebase apps ship their whole client config publicly — a Hosting site serves
 * it at the reserved `/__/firebase/init.json`, and it is otherwise inlined in the
 * page. From `projectId` + the public web `apiKey` we can ask, anonymously,
 * whether the project's Firestore collections and Realtime Database are readable
 * without auth — the single most common Firebase leak (rules left at `allow
 * read: if true`, or a client-side password gate over an open database).
 *
 * We only issue bounded GETs to the documented REST endpoints and read back
 * document COUNTS and FIELD NAMES (never field values) and RTDB top-level key
 * names (a shallow read). A 200 with documents / a non-null root means anonymous
 * read is allowed; 403/401 means it is denied; 404 means absent.
 */

const FIRESTORE_ORIGIN = 'https://firestore.googleapis.com';
const MAX_COLLECTIONS = 30;

export interface FirebaseConfig {
  readonly projectId: string | null;
  readonly apiKey: string | null;
  readonly databaseURL: string | null;
  readonly storageBucket: string | null;
}

export interface FirebaseScanResult {
  readonly findings: readonly WebFinding[];
  readonly notes: readonly string[];
}

const validProject = (id: string): boolean => /^[a-z][a-z0-9-]{3,29}$/.test(id);

/** Parse a Firebase client config from init.json or an inline JS/JSON object. */
export function parseFirebaseConfig(text: string): FirebaseConfig {
  const pick = (key: string) => text.match(new RegExp(`["']?${key}["']?\\s*[:=]\\s*["']([^"']*)["']`))?.[1] ?? null;
  const projectId = pick('projectId');
  return {
    projectId: projectId && validProject(projectId) ? projectId : null,
    apiKey: text.match(/AIza[0-9A-Za-z_-]{35}/)?.[0] ?? null,
    databaseURL: pick('databaseURL') || null,
    storageBucket: pick('storageBucket') || null,
  };
}

// Words that are commonly quoted string literals but are not collection names.
const STOP = new Set(['true','false','null','undefined','class','style','value','button','click','change','input','submit','hidden',
  'div','span','label','click','length','name','type','text','json','html','http','https','post','get','none','block','flex','auto',
  'left','right','center','width','height','color','error','string','number','object','array','function','default','target','event']);

const COMMON_COLLECTIONS: readonly string[] = ['users','user','profiles','posts','messages','chats','comments','products','orders',
  'items','events','notes','todos','config','settings','public','data'];

/**
 * Candidate Firestore collection names. Firestore cannot be enumerated
 * anonymously, so app-derived names carry the signal and come first: REST
 * `/documents/<name>` references, `collection(...)` calls, and members of
 * string-array literals like `['dersler','ziyaretciler','ziyaretler']` (a common
 * way apps list their collections). The generic common-name seed fills any
 * remaining slots last. We do not spray every quoted literal in the bundle.
 */
export function firestoreCollectionCandidates(documents: readonly { readonly text: string }[], seedCommon = true): string[] {
  const appNames = new Set<string>();
  const add = (raw: string | undefined) => { const n = (raw ?? '').trim(); if (/^[a-z][a-z0-9_-]{2,39}$/i.test(n) && !STOP.has(n.toLowerCase())) appNames.add(n); };
  for (const { text } of documents) {
    for (const m of text.matchAll(/\/documents\/([a-zA-Z0-9_-]+)/g)) add(m[1]);
    for (const m of text.matchAll(/\.collection\(\s*["'`]([^"'`]+)["'`]/g)) add(m[1]);
    for (const m of text.matchAll(/\bcollection(?:Group)?\(\s*\w+\s*,\s*["'`]([^"'`]+)["'`]/g)) add(m[1]);
    // String-array literals of 2+ quoted identifiers — a frequent collection-list idiom.
    for (const arr of text.matchAll(/\[\s*((?:["'][a-z][a-z0-9_-]{2,39}["']\s*,\s*)+["'][a-z][a-z0-9_-]{2,39}["'])\s*\]/gi))
      for (const lit of arr[1]!.matchAll(/["']([a-z][a-z0-9_-]{2,39})["']/gi)) add(lit[1]);
  }
  const out = [...appNames];
  if (seedCommon) for (const c of COMMON_COLLECTIONS) if (!appNames.has(c)) out.push(c);
  return out.slice(0, MAX_COLLECTIONS);
}

export async function probeFirestore(projectId: string, apiKey: string | null, collections: readonly string[],
  options: { firestoreOrigin?: string } = {}): Promise<FirebaseScanResult> {
  if (!validProject(projectId)) return { findings: [], notes: [] };
  const origin = (options.firestoreOrigin ?? FIRESTORE_ORIGIN).replace(/\/+$/, '');
  const names = [...new Set(collections)].filter(c => /^[a-zA-Z0-9_-]{1,100}$/.test(c)).slice(0, MAX_COLLECTIONS);
  const findings: WebFinding[] = [];
  const denied: string[] = [];
  const queue = [...names];
  const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
    for (;;) {
      const collection = queue.shift();
      if (!collection) break;
      const finding = await probeCollection(origin, projectId, apiKey, collection, denied);
      if (finding) findings.push(finding);
    }
  });
  await Promise.all(workers);
  findings.sort((a, b) => a.title.localeCompare(b.title));
  const notes: string[] = [];
  if (denied.length) notes.push(`${denied.length} Firestore collection(s) denied anonymous reads: ${denied.sort().slice(0, 20).join(', ')}. Denied reads do not establish that every collection is protected.`);
  return { findings, notes };
}

async function probeCollection(origin: string, projectId: string, apiKey: string | null, collection: string, denied: string[]): Promise<WebFinding | null> {
  const url = `${origin}/v1/projects/${projectId}/databases/(default)/documents/${encodeURIComponent(collection)}?pageSize=1` + (apiKey ? `&key=${encodeURIComponent(apiKey)}` : '');
  const response = await fetchDocument(url, { timeoutMs: 10_000, maxBytes: 256_000, init: { redirect: 'manual', headers: { accept: 'application/json' } } });
  if (!response.ok) return null;
  const { status, bodyText } = response.value;
  if (status === 404) return null;
  if (status === 401 || status === 403) { denied.push(collection); return null; }
  if (status < 200 || status >= 300) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(bodyText); } catch { return null; }
  if (!parsed || typeof parsed !== 'object') return null;
  const docs = Array.isArray((parsed as Record<string, unknown>)['documents']) ? (parsed as { documents: unknown[] }).documents : [];
  const id = `firestore:${projectId}:${collection}`;
  if (!docs.length) {
    if ('documents' in (parsed as object) || Object.keys(parsed as object).length === 0) return {
      id, fingerprint: id, severity: 'medium', category: 'firestore', status: 'observation', confidence: 'medium', disposition: 'needs-verification',
      title: `Firestore collection readable anonymously (empty): ${collection}`,
      summary: 'An anonymous read of this Firestore collection succeeded but returned no documents. Public read is allowed; the collection may be empty.',
      evidence: `GET /v1/projects/${projectId}/databases/(default)/documents/${collection} → HTTP 200 with no documents.`,
      recommendation: 'Confirm whether anonymous read is intended. If not, tighten the Firestore security rules for this collection.',
    };
    return null;
  }
  const first = docs[0] as Record<string, unknown>;
  const fieldNames = first && typeof first === 'object' && first['fields'] && typeof first['fields'] === 'object'
    ? Object.keys(first['fields'] as object).slice(0, 15) : [];
  return {
    id, fingerprint: id, severity: 'high', category: 'firestore', status: 'observation', confidence: 'high', disposition: 'needs-verification',
    title: `Public Firestore collection: ${collection}`,
    summary: 'Anyone can read this Firestore collection anonymously over the REST API using the public web key. A client-side gate does not protect it; only security rules do. Public intent is unverified.',
    evidence: `GET /v1/projects/${projectId}/databases/(default)/documents/${collection} → HTTP 200 with document(s)` + (fieldNames.length ? `. Field names: ${fieldNames.join(', ')}` : '') + '. Field values were not retrieved.',
    recommendation: 'If this data is not meant to be public, restrict the collection in your Firestore security rules (e.g. require request.auth, or scope reads to the owner). Field names alone do not establish sensitivity — review the data.',
  };
}

/** Candidate RTDB base URLs from the config databaseURL and the default-instance naming. */
export function rtdbCandidates(config: FirebaseConfig): string[] {
  const out = new Set<string>();
  const addUrl = (raw: string | null | undefined) => { if (!raw) return; try { const u = new URL(raw); if (/\.firebaseio\.com$|\.firebasedatabase\.app$/.test(u.hostname)) out.add(u.origin); } catch {} };
  addUrl(config.databaseURL);
  if (config.projectId && validProject(config.projectId)) addUrl(`https://${config.projectId}-default-rtdb.firebaseio.com`);
  return [...out].slice(0, 2);
}

export async function probeRtdb(candidates: readonly string[]): Promise<FirebaseScanResult> {
  const findings: WebFinding[] = [];
  const notes: string[] = [];
  for (const origin of [...new Set(candidates)].slice(0, 2)) {
    const response = await fetchDocument(`${origin}/.json?shallow=true`, { timeoutMs: 10_000, maxBytes: 128_000, init: { redirect: 'manual', headers: { accept: 'application/json' } } });
    if (!response.ok) continue;
    const { status, bodyText } = response.value;
    if (status === 404) continue;
    if (status === 401 || status === 403) { notes.push(`Realtime Database ${origin} denied anonymous root reads (HTTP ${status}). Specific child paths were not checked.`); continue; }
    if (status < 200 || status >= 300) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(bodyText); } catch { continue; }
    const id = `rtdb:${origin}`;
    if (parsed && typeof parsed === 'object') {
      const keys = Object.keys(parsed as object).slice(0, 20);
      findings.push({ id, fingerprint: id, severity: 'critical', category: 'firebase-rtdb', status: 'observation', confidence: 'high', disposition: 'needs-verification',
        title: `Open Realtime Database: ${new URL(origin).hostname}`,
        summary: 'The Realtime Database root is readable anonymously — the entire tree can be enumerated without auth. This is almost always a security-rules misconfiguration.',
        evidence: `GET ${origin}/.json?shallow=true → HTTP 200. Top-level keys: ${keys.join(', ') || '(none)'}. A shallow read of key names only; values were not retrieved.`,
        recommendation: 'Set Realtime Database rules to deny anonymous reads (e.g. ".read": "auth != null") and scope access per node. Rotate anything sensitive that was exposed.' });
    } else if (parsed === null) {
      notes.push(`Realtime Database ${origin} returned null at the root to an anonymous read (open but empty, or no data visible). Confirm the rules.`);
    }
  }
  return { findings, notes };
}
