/**
 * Shared static-extraction helpers used by both the lightweight fetch recon and
 * the REA deep scan. All operate on already-fetched script/HTML text — they
 * read code to find the backend the app talks to, never execute it.
 */

import type { SupabaseKey } from '../domain/target.js';

const SUPABASE_URL_RE = /https?:\/\/[a-z0-9-]+\.supabase\.(?:co|in)/gi;
const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const PUBLISHABLE_RE = /sb_publishable_[A-Za-z0-9_-]{16,}/g;
const SECRET_KEY_RE = /sb_secret_[A-Za-z0-9_-]{16,}/g;

export interface ExtractedCreds {
  readonly restUrl: string | null;
  readonly anonKey: string | null;
  readonly warnings: readonly string[];
  readonly keys: readonly SupabaseKey[];
}

/** Find the Supabase project URL and prefer a JWT whose decoded role is "anon". */
export function extractSupabaseCreds(text: string): ExtractedCreds {
  const warnings: string[] = [];
  const urlMatch = text.match(SUPABASE_URL_RE);
  const restUrl = urlMatch ? urlMatch[0].replace(/\/+$/, '') : null;

  const jwts = [...new Set(text.match(JWT_RE) ?? [])];
  const keys: SupabaseKey[] = [];
  let anonKey: string | null = null;
  for (const jwt of jwts) {
    const role = decodeJwtRole(jwt);
    if (role === 'anon' || role === 'service_role') keys.push({ kind: role, value: jwt });
    if (role === 'anon' && !anonKey) anonKey = jwt;
    if (role === 'service_role') warnings.push('A service_role JWT pattern was found in public code. Validity and permissions are unverified; confirm ownership and rotate any real exposed credential.');
  }
  const publishable = [...new Set(text.match(PUBLISHABLE_RE) ?? [])];
  keys.push(...publishable.map(value => ({ kind: 'publishable' as const, value })));
  if (!anonKey) anonKey = publishable[0] ?? null;

  const secrets = [...new Set(text.match(SECRET_KEY_RE) ?? [])];
  keys.push(...secrets.map(value => ({ kind: 'secret' as const, value })));
  if (secrets.length) warnings.push('A sb_secret_* key pattern was found in public code. Validity and permissions are unverified; confirm ownership and rotate any real exposed credential.');

  if(new Set(urlMatch ?? []).size>1 || new Set(keys.filter(k=>k.kind==='anon'||k.kind==='publishable').map(k=>k.value)).size>1) {
    anonKey=null;
    warnings.push('Multiple Supabase projects or public keys were found. Automatic credential pairing was skipped; supply an explicit project/public-key pair or inspect separately observed requests.');
  }
  if(anonKey?.startsWith('eyJ') && restUrl) {
    try {const payload=JSON.parse(Buffer.from(anonKey.split('.')[1]!,'base64url').toString());if(typeof payload.ref==='string' && payload.ref!==new URL(restUrl).hostname.split('.')[0]){anonKey=null;warnings.push('Public JWT project reference does not match the discovered origin. Automatic credential pairing was skipped.');}} catch {}
  }

  return { restUrl, anonKey, warnings, keys };
}

/** Table names from supabase-js `.from('x')` calls and `/rest/v1/x` REST paths. */
export function extractTables(text: string, restUrl: string | null): string[] {
  const names = new Set<string>();
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const name = raw.trim();
    if (/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(name) && name !== 'rpc') names.add(name);
  };
  // A storage.from call is a bucket, not a database table.
  for (const m of text.matchAll(/\.from\(\s*["'`]([^"'`]+)["'`]\s*\)/g)) {
    if (!/\.storage\s*$/.test(text.slice(Math.max(0, m.index! - 128), m.index))) add(m[1]);
  }
  if (restUrl) {
    const host = (() => {
      try {
        return new URL(restUrl).host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      } catch {
        return null;
      }
    })();
    if (host) {
      for (const m of text.matchAll(new RegExp(`${host}\\/rest\\/v1\\/([a-zA-Z_][a-zA-Z0-9_]*)`, 'g'))) add(m[1]);
    }
  }
  return [...names];
}

export function extractBuckets(text: string): string[] {
  return matchCalls(text, /\.storage\s*\.from\(\s*["'`]([^"'`]+)["'`]/g);
}

export function extractRpcs(text: string): string[] {
  return matchCalls(text, /\.rpc\(\s*["'`]([^"'`]+)["'`]/g);
}

function matchCalls(text: string, re: RegExp): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(re)) {
    const v = (m[1] ?? '').trim();
    if (v && v.length <= 128 && !v.includes('${')) out.add(v);
  }
  return [...out];
}

function decodeJwtRole(jwt: string): string | null {
  try {
    const payload = jwt.split('.')[1];
    if (!payload) return null;
    const json = Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const obj = JSON.parse(json) as { role?: unknown };
    return typeof obj.role === 'string' ? obj.role : null;
  } catch {
    return null;
  }
}
