/**
 * Minimal tagged Result. Boundary values (network responses, parsed schemas)
 * are modeled as explicit success/failure rather than thrown exceptions, so
 * partial facts and failure reasons survive to the report instead of being lost.
 */

import type { SupabaseKey } from './target.js';
import type { SiteStructure } from './structure.js';

export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E> = { readonly ok: false; readonly error: E };
export type Result<T, E = AuditError> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const err = <E>(error: E): Err<E> => ({ ok: false, error });

export const isOk = <T, E>(r: Result<T, E>): r is Ok<T> => r.ok;
export const isErr = <T, E>(r: Result<T, E>): r is Err<E> => !r.ok;

/** Tagged error algebra for the audit pipeline. */
export type AuditError =
  | { readonly kind: 'network'; readonly detail: string; readonly status?: number }
  | { readonly kind: 'not-supabase'; readonly detail: string }
  | { readonly kind: 'schema-parse'; readonly detail: string }
  | { readonly kind: 'unauthorized-target'; readonly detail: string }
  | { readonly kind: 'recon-failed'; readonly detail: string; readonly warnings?: readonly string[];
      readonly keys?: readonly SupabaseKey[]; readonly restUrl?: string | null; readonly structure?: SiteStructure };

export const networkError = (detail: string, status?: number): AuditError =>
  status === undefined ? { kind: 'network', detail } : { kind: 'network', detail, status };
