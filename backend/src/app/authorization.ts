import type { Authorization } from '../domain/target.js';

/**
 * Records the operator's stated authorization context for evidence provenance.
 * This is not independent verification of ownership. The local CLI/dashboard
 * assume owner-operated use and permit an explicit basis override.
 */
export function recordAuthorization(basis: string): Authorization {
  const trimmed = basis.trim();
  if (trimmed.length === 0) {
    throw new Error('Authorization basis must be non-empty (e.g. "I own example.com").');
  }
  return { confirmed: true, basis: trimmed, at: new Date().toISOString() };
}
