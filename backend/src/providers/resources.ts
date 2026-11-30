import { randomBytes } from 'node:crypto';
import type { BackendConnection, BackendKind, DataResource, PrivateResource, ReadResult } from '../domain/resource.js';
import { detectKeys, inspectSample, fingerprint } from '../domain/exposure.js';
import { fetchDocument } from '../net/fetch.js';
import { displayUrl, isDataReadUrl } from '../net/scope.js';
import type { RequestBudget } from '../server/budget.js';

export function backendKind(url: URL): BackendKind {
  if (/\.firebaseio\.com$|\.firebasedatabase\.app$/.test(url.hostname) || url.pathname.startsWith('/rtdb/')) return 'firebase-rtdb';
  if (url.hostname === 'firestore.googleapis.com' || /\/v1\/projects\/[^/]+\/databases\/[^/]+\/documents\//.test(url.pathname)) return 'firestore';
  if (url.pathname.startsWith('/rest/v1/')) return 'supabase';
  return 'rest';
}
export function connectionFor(url: URL, kind = backendKind(url)): BackendConnection {
  const namespace=kind==='firestore'?url.pathname.match(/\/projects\/[^/]+\/databases\/[^/]+/)?.[0] ?? 'unknown':'';
  return { id: fingerprint(`${url.origin}:${kind}:${namespace}`), kind, origin: url.origin,
    capabilities: { discover: kind === 'supabase', anonymousRead: true, sample: true, paginate: kind !== 'firebase-rtdb', repeat: true, compareRoles: true },
    limitation: kind === 'rest' ? 'Only referenced or supplied JSON reads. No underlying database enumeration; pagination requires a response next link.'
      : kind === 'firestore' ? 'Known document/collection paths only. Project config cannot enumerate collections. No runQuery or mutations.'
      : kind === 'firebase-rtdb' ? 'Known non-root JSON paths only, bounded by orderBy/limitToFirst. Cursor resume is unsupported.'
      : 'Selected PostgREST resources only. Hidden tables and complete RLS policy definitions remain unknown.' };
}
export function resourceFromUrl(input: string, source: 'code'|'network'|'owner', location: string,
  approvedOrigins: readonly string[], status: number | null = null): PrivateResource | null {
  try {
    const url = new URL(input);
    if (!approvedOrigins.includes(url.origin) || !isDataReadUrl(input)) return null;
    const kind = backendKind(url);
    if (kind === 'supabase' && !/^\/rest\/v1\/[^/]+$/.test(url.pathname)) return null;
    if (kind === 'firebase-rtdb' && (!url.pathname.endsWith('.json') || /^\/(?:rtdb\/)?\.json$/.test(url.pathname))) return null;
    if (kind === 'firestore' && !/\/documents\/[^:]+$/.test(url.pathname)) return null;
    if (kind === 'rest' && !/\/api(?:\/|$)|\.json$/.test(url.pathname) && source === 'code') return null;
    const connection = connectionFor(url, kind);
    const pub: DataResource = { id: randomBytes(16).toString('hex'), connectionId: connection.id,
      name: displayUrl(url.href), backend: kind, anonymous: 'not-tested', rowCount: null, columns: [],
      evidence: [{ source, location, request: `GET ${displayUrl(url.href)}`, status }],
      pagination: kind === 'supabase' ? 'offset' : kind === 'firestore' ? 'cursor' : kind === 'rest' ? 'response-link' : 'unsupported' };
    return { public: pub, url: url.href, approvedOrigin: url.origin, headers: {} };
  } catch { return null; }
}
export function discoverResources(text: string, sourceUrl: string, approvedOrigins: readonly string[]): PrivateResource[] {
  const literals = [...text.matchAll(/(?:fetch\s*\(|axios\.get\s*\(|["'](?:url|endpoint)["']\s*:)\s*["'`]([^"'`\s]+)["'`]/g)].map(m=>m[1]!);
  for (const m of text.matchAll(/https?:\/\/[^\s"'`<>\\]+(?:\.json|\/documents\/[^\s"'`<>\\]+)/g)) literals.push(m[0]);
  // Resolve only literal provider references with one unambiguous project config in this document.
  const databaseUrls=[...text.matchAll(/databaseURL["']?\s*:\s*["'](https:\/\/[^"']+)["']/g)].map(m=>m[1]!);
  if(new Set(databaseUrls).size===1) for(const match of text.matchAll(/\bref\(\s*\w+\s*,\s*["']([\w/-]+)["']\s*\)/g)) {
    try {const base=new URL(databaseUrls[0]!);literals.push(new URL(match[1]+'.json',base.origin+'/').href);} catch {}
  }
  const projects=[...new Set([...text.matchAll(/projectId["']?\s*:\s*["']([a-z0-9-]+)["']/g)].map(m=>m[1]!))];
  if(projects.length===1 && approvedOrigins.includes('https://firestore.googleapis.com')) for(const match of text.matchAll(/\b(?:collection|doc)\(\s*\w+\s*,\s*["']([\w-]+)["'](?:\s*,\s*["']([\w-]+)["'])?\s*\)/g)) {
    literals.push('https://firestore.googleapis.com/v1/projects/'+projects[0]+'/databases/(default)/documents/'+match[1]+(match[2]?'/'+match[2]:''));
  }
  return literals.slice(0,100).map(raw => { try { return resourceFromUrl(new URL(raw, sourceUrl).href, 'code', displayUrl(sourceUrl), approvedOrigins); } catch { return null; } })
    .filter((r): r is PrivateResource => !!r);
}

const obj = (v: unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function firestoreValue(v: unknown): unknown {
  if (!obj(v)) return v;
  if ('mapValue' in v && obj(v['mapValue'])) return decodeFields(v['mapValue']['fields']);
  if ('arrayValue' in v && obj(v['arrayValue'])) return (v['arrayValue']['values'] as unknown[] ?? []).map(firestoreValue);
  for (const k of ['stringValue','integerValue','doubleValue','booleanValue','timestampValue','nullValue']) if (k in v) return v[k];
  return '[unsupported Firestore value]';
}
function decodeFields(fields: unknown): Record<string,unknown> { return obj(fields) ? Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,firestoreValue(v)])) : {}; }

/** One bounded read. No invented counts/limits for arbitrary REST endpoints. */
export async function readResource(resource: PrivateResource, budget: RequestBudget, options: {
  limit: number; continuation?: string; signal?: AbortSignal; timeoutMs?: number; maxBytes?: number;
  identityHeaders?: Record<string,string>;
}): Promise<ReadResult> {
  const started = Date.now();
  const base = (outcome: ReadResult['outcome'], detail: string, extra: Partial<ReadResult> = {}): ReadResult => ({ outcome, detail,
    rows: [], columns: [], total: null, next: null, status: null, retryAfter: null, bytes: 0,
    durationMs: Date.now()-started, findings: [], keys: [], ...extra });
  if (options.signal?.aborted) return base('cancelled','Cancelled before the next request.');
  if (!Number.isSafeInteger(options.limit) || options.limit<1 || options.limit>1000) return base('unknown','Choose 1–1000 rows.');
  const url = new URL(options.continuation ?? resource.url);
  if (url.origin !== resource.approvedOrigin || url.pathname!==new URL(resource.url).pathname || !isDataReadUrl(url.href)) return base('unknown','Request is outside the approved read scope.');
  const identityHeaders={...options.identityHeaders};
  if (resource.public.backend === 'firebase-rtdb') {
    if(!url.searchParams.has('orderBy'))url.searchParams.set('orderBy','"$key"');
    const limitKey=url.searchParams.has('limitToLast')?'limitToLast':'limitToFirst';
    const previous=Number(url.searchParams.get(limitKey));
    url.searchParams.set(limitKey,String(Number.isSafeInteger(previous)&&previous>0?Math.min(previous,options.limit):options.limit));
    // Firebase ID-token REST auth uses the documented auth query parameter.
    // It is created only here, in memory, after the original read scope is validated.
    const bearer=identityHeaders['authorization']?.match(/^Bearer (.+)$/)?.[1];
    if(bearer){url.searchParams.set('auth',bearer);delete identityHeaders['authorization'];}
  }
  if (resource.public.backend === 'firestore') {
    const path = url.pathname.split('/documents/')[1];
    if (!path) return base('unknown','Firestore requires a known document/collection path.');
    if (path.split('/').length % 2 === 1) url.searchParams.set('pageSize',String(options.limit));
  }
  if (resource.public.backend === 'supabase') { url.searchParams.set('limit',String(options.limit)); if (!url.searchParams.has('select')) url.searchParams.set('select','*'); }
  if (!budget.take()) return base('budget-exhausted','Auditor request budget exhausted. This is not a target-side block.');
  const response = await fetchDocument(url.href, { timeoutMs: options.timeoutMs ?? 10_000, maxBytes: options.maxBytes ?? 512_000,
    ...(options.signal ? { signal: options.signal } : {}), init: { redirect: 'manual',
      headers: { accept: 'application/json', ...resource.headers, ...identityHeaders } } });
  if (!response.ok) return base(options.signal?.aborted ? 'cancelled' : 'unknown', 'No complete usable response: ' + response.error.detail,
    { status:response.error.kind==='network'?response.error.status ?? null:null });
  const { status, headers, bodyText } = response.value;
  const facts = { status, bytes: Buffer.byteLength(bodyText), retryAfter: headers.get('retry-after')?.slice(0,80) ?? null };
  if (status === 401 || status === 403) return base('denied',`Target denied this identity (HTTP ${status}).`,facts);
  if (status === 429) return base('rate-limited','Target returned HTTP 429. No retry was sent.', facts);
  if (status<200 || status>=300) return base('unknown',`Target HTTP ${status}; redirects are not followed.`,facts);
  if (!/\bjson\b/i.test(headers.get('content-type') ?? '')) return base('unknown','Response is not declared JSON.',facts);
  let value: unknown;
  try { value = JSON.parse(bodyText); } catch { return base('unknown','Malformed JSON response.',facts); }
  if (obj(value) && ('error' in value || 'errors' in value || value['success']===false || value['status']==='error')) return base('unknown','JSON error envelope; read access is unverified.', facts);
  let rows: unknown[];
  let next: string | null = null;
  let total: number | null = null;
  if (resource.public.backend === 'firestore') {
    if (value === null || !obj(value)) return base('unknown','Invalid Firestore response.',facts);
    if (Array.isArray(value['documents'])) rows = value['documents'].map(d=>obj(d) && obj(d['fields']) ? decodeFields(d['fields']) : null);
    else if ('fields' in value && typeof value['name'] === 'string') rows = [decodeFields(value['fields'])];
    else if (Object.keys(value).length === 0) rows = [];
    else return base('unknown','Firestore document/list response could not be verified.',facts);
    if (typeof value['nextPageToken'] === 'string' && value['nextPageToken'].length<=4096) {
      const n = new URL(url); n.searchParams.set('pageToken',value['nextPageToken']); next=n.href;
    }
  } else if (resource.public.backend === 'firebase-rtdb') {
    if (value === null) rows=[];
    else if (Array.isArray(value)) rows=value.filter(v=>v!==null);
    else if (obj(value)) rows=Object.values(value).some(v=>v!==null && typeof v!=='object')
      ? [value] : Object.entries(value).map(([key,v])=>obj(v)?{...v,_key:key}:{_key:key,value:v});
    else rows=[{ value }];
  } else {
    const collection = obj(value) ? 'data' in value?value['data']:'items' in value?value['items']:'results' in value?value['results']:value : value;
    rows = Array.isArray(collection) ? collection : collection === null ? [] : obj(collection) ? Object.keys(collection).length?[collection]:[] : [];
    if (!Array.isArray(collection) && !obj(collection) && collection!==null) return base('unknown','Expected a JSON object or array.',facts);
    if (obj(value)) {
      const candidate = value['next'] ?? (obj(value['links']) ? value['links']['next'] : undefined);
      if (typeof candidate === 'string' && candidate) { try { next=new URL(candidate,url).href; } catch {} }
      if (typeof value['total'] === 'number' && Number.isSafeInteger(value['total']) && value['total']>=rows.length) total=value['total'];
    }
    const link = headers.get('link')?.match(/<([^>]+)>;\s*rel="?next"?/i)?.[1];
    if (link) { try { next=new URL(link,url).href; } catch {} }
    if (resource.public.backend === 'supabase') {
      const range = headers.get('content-range')?.match(/^(\d+)-(\d+)\/(\d+|\*)$/);
      const offset=Number(url.searchParams.get('offset') ?? 0);
      if (rows.length && (!range || Number(range[1])!==offset || Number(range[2])-offset+1!==rows.length)) next=null;
      else if (range && rows.length) {
        total=range[3]==='*'?null:Number(range[3]);
        if (total===null || offset+rows.length<total) { const n=new URL(url); n.searchParams.set('offset',String(offset+rows.length)); next=n.href; }
      }
    }
  }
  if (rows.some(r=>!obj(r))) return base('unknown','Expected object records; response structure is unsupported.',facts);
  if (resource.public.backend !== 'rest' && rows.length>options.limit) return base('unknown','Target ignored the requested row limit; response discarded.',facts);
  if (next && (new URL(next).origin!==resource.approvedOrigin || new URL(next).pathname!==new URL(resource.url).pathname || !isDataReadUrl(next) || next===url.href)) next=null;
  const observed=rows as Record<string,unknown>[];
  // Generic REST may ignore row limits; return a bounded local sample without pretending the target honored one.
  const retained=observed.slice(0,options.limit);
  const findings=options.identityHeaders ? [] : inspectSample(retained,resource.public.name);
  return base(retained.length?'readable':'empty',
    observed.length>options.limit ? `Received ${observed.length} records; retained ${options.limit}. No server row-limit guarantee or safe offset resume.`
      : 'Anonymous/read identity response observed. Public intent and complete database coverage remain unverified.',
    { ...facts, rows:retained, columns:[...new Set(retained.flatMap(Object.keys))], next:observed.length>options.limit?null:next, total,
      findings, keys:options.identityHeaders?[]:detectKeys(JSON.stringify(retained.slice(0,25)), resource.public.name) });
}
