import { type AuditError, type Result, err, ok } from '../../domain/result.js';

/** A structural check, not a JWT signature verification. The API verifies signatures. */
export function isAnonymousKey(key: string): boolean {
  if (/^sb_publishable_[A-Za-z0-9_-]{16,}$/.test(key)) return true;
  const parts = key.split('.');
  if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return false;
  try {
    const payload: unknown = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    return typeof payload === 'object' && payload !== null && !Array.isArray(payload) &&
      (payload as Record<string, unknown>)['role'] === 'anon';
  } catch { return false; }
}

export function normalizeSupabaseOrigin(input: string): Result<string, AuditError> {
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash ||
      !/^\/(?:rest\/v1\/?)?$/.test(url.pathname)) throw new Error('invalid origin');
    return ok(url.origin);
  } catch {
    return err({ kind: 'not-supabase', detail: 'Provide an HTTP(S) project origin or /rest/v1 URL without credentials, query, or fragment.' });
  }
}

export function validateAnonymousKey(key: string): Result<string, AuditError> {
  return isAnonymousKey(key.trim()) ? ok(key.trim()) : err({ kind: 'not-supabase',
    detail: 'Anonymous checks require an anon-role JWT or sb_publishable_* key. Privileged and unknown keys are not used.' });
}
