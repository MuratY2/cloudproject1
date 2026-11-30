import { type AuditError, type Result, networkError, err, ok } from '../../domain/result.js';
import { fetchDocument } from '../../net/fetch.js';
import { validateAnonymousKey } from './target.js';

export interface HttpResponse {
  readonly status: number;
  readonly headers: Headers;
  readonly bodyText: string;
}
export interface SupabaseRequestOptions {
  readonly anonKey: string;
  readonly headers?: Record<string, string>;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}
export interface SupabaseWriteOptions extends SupabaseRequestOptions {
  /** POST is restricted to Storage's read-only list API. No target mutations. */
  readonly method: 'GET' | 'POST';
  readonly body?: string;
}

export function supabaseGet(url: string, options: SupabaseRequestOptions): Promise<Result<HttpResponse, AuditError>> {
  return supabaseRequest(url, { ...options, method: 'GET' });
}

export async function supabaseRequest(url: string, options: SupabaseWriteOptions): Promise<Result<HttpResponse, AuditError>> {
  const key = validateAnonymousKey(options.anonKey);
  if (!key.ok) return key;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return err(networkError('Invalid request URL.')); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return err(networkError('Invalid HTTP(S) request URL.'));
  if (options.method !== 'GET' && !(options.method === 'POST' && /^\/storage\/v1\/object\/list\/[^/]+$/.test(parsed.pathname))) {
    return err(networkError('Only GET and read-only Storage list requests are supported.'));
  }
  const headers = new Headers(options.headers);
  headers.delete('authorization');
  headers.set('apikey', key.value);
  // Publishable keys are opaque API keys, not bearer JWTs.
  if (!key.value.startsWith('sb_publishable_')) headers.set('authorization', `Bearer ${key.value}`);
  headers.set('accept', 'application/json');
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  const response = await fetchDocument(url, {
    timeoutMs: options.timeoutMs ?? 15_000, maxBytes: options.maxBytes ?? 5_000_000,
    init: { method: options.method, redirect: 'manual',
      ...(options.body !== undefined ? { body: options.body } : {}),
      headers },
  });
  if (!response.ok) return response;
  if (response.value.status >= 300 && response.value.status < 400) return err(networkError('Redirect not followed; target credentials remain on the selected origin.', response.value.status));
  return ok(response.value);
}
