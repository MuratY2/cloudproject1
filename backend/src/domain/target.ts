/**
 * A target is the backend the caller owns or is authorized to test, plus the
 * recorded authorization that gates every network probe. Authorization is a
 * first-class value: no probe runs without it, and it is stamped onto the report.
 */

/** Recognized key values found in client code; JWT roles are decoded, not verified. */
export interface SupabaseKey {
  readonly kind: 'anon' | 'publishable' | 'service_role' | 'secret';
  readonly value: string;
}

export interface SupabaseTarget {
  readonly kind: 'supabase';
  /** Project REST origin, e.g. https://abcd.supabase.co */
  readonly restUrl: string;
  /** Anon (publishable) key — the key a normal web visitor already holds. */
  readonly anonKey: string;
  /** Where the URL/key came from, preserved as evidence provenance. */
  readonly source: 'cli-flag' | 'recon';
  /** The site the caller pointed us at, if different from restUrl (for the report). */
  readonly originUrl?: string;
}

export interface Authorization {
  /** Caller asserted ownership or written authorization to test this target. */
  readonly confirmed: true;
  /** Free-text basis the caller supplied (e.g. "I own tercihrobotu.org"). */
  readonly basis: string;
  /** ISO timestamp the confirmation was recorded. */
  readonly at: string;
}
