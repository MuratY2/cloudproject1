/**
 * A finding is the unit of the report. Every finding separates what was
 * OBSERVED (a response, a count) from what was INFERRED (PII-ness from a column
 * name, likely impact). Uncertainty is preserved, never flattened into a
 * false certainty — so you can trust the "high" labels and verify them yourself.
 */

import type { SupabaseKey } from './target.js';
import type { SiteStructure } from './structure.js';

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export type EpistemicStatus = 'observation' | 'inference' | 'unknown';

export interface Evidence {
  /** What we actually did/saw, phrased as an observation. */
  readonly observation: string;
  /** The exact request method + path used, for your own re-verification. */
  readonly request: string;
  /** Relevant response facts (status, Content-Range), no row data. */
  readonly response: string;
}

export interface Finding {
  readonly id: string;
  readonly severity: Severity;
  readonly table: string;
  readonly title: string;
  /** One-line summary of the issue. */
  readonly summary: string;
  /** Whether the core claim is observed or inferred. */
  readonly status: EpistemicStatus;
  readonly evidence: Evidence;
  /** Rows the anon role could see (null when PostgREST didn't disclose the count). */
  readonly rowCount?: number | null;
  /** Columns that drove a PII-based severity bump, if any (inference). */
  readonly sensitiveColumns?: readonly string[];
  /** Copy-paste, count-only command to reproduce against YOUR target. */
  readonly reproduction: string;
  /** Deterministic suggested fix (SQL). Review before applying. */
  readonly suggestedFix: string;
}

export interface StorageBucketResult {
  readonly bucket: string;
  /** Whether the anon role could list objects in the bucket. */
  readonly anonListable: boolean | null;
  readonly status: 'listable' | 'denied' | 'no-visible-objects' | 'not-found' | 'unknown';
  /** Objects returned by the anon list (capped), or null if not listable. */
  readonly objectCount: number | null;
  readonly sampleNames: readonly string[];
  readonly severity: Severity;
  readonly detail: string;
  readonly suggestedFix: string;
}

/** A website-level security finding (headers, exposed files, CORS, secrets, …). */
export interface WebFinding {
  readonly fingerprint?: string;
  readonly status?: EpistemicStatus;
  readonly confidence?: 'high' | 'medium' | 'low';
  readonly disposition?: 'actionable' | 'needs-verification' | 'diagnostic';
  readonly id: string;
  readonly severity: Severity;
  readonly category: string;
  readonly title: string;
  readonly summary: string;
  /** What was checked and what came back. */
  readonly evidence: string;
  readonly recommendation: string;
}

export interface DeepScanInfo {
  readonly scriptsObserved: number;
  readonly endpoints: readonly string[];
  readonly routes: readonly string[];
  readonly apiPaths: readonly string[];
  readonly fingerprints: readonly string[];
  readonly sourceMapsAvailable: boolean;
}

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export type TableAccessStatus = 'readable' | 'denied' | 'no-visible-rows' | 'unknown' | 'not-found' | 'not-probed';

export interface TableAccessResult {
  readonly table: string;
  readonly status: TableAccessStatus;
  readonly rowCount: number | null;
  readonly columns: readonly string[];
  readonly detail: string;
}

export interface AuditReport {
  readonly connections?: readonly import('./resource.js').BackendConnection[];
  readonly resources?: readonly import('./resource.js').DataResource[];
  readonly keys?: readonly import('./exposure.js').DetectedKey[];
  readonly structure?: SiteStructure;
  /** Full key inventory for the authenticated operator. Privileged keys are displayed but never probed. */
  readonly supabase?: {
    readonly restUrl: string | null;
    readonly keys: readonly (SupabaseKey & { readonly usedForProbing: boolean })[];
  };
  readonly target: string;
  readonly authorizationBasis: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly tablesExamined: number;
  readonly tablesTotal: number;
  readonly findings: readonly Finding[];
  /** Every selected table/candidate, including failed and skipped checks. */
  readonly tableResults: readonly TableAccessResult[];
  /** Requests explicitly denied to anon; does not establish that RLS is enabled. */
  readonly securedTables: readonly string[];
  /** Storage buckets checked for anonymous listing, if any were probed. */
  readonly storageBuckets?: readonly StorageBucketResult[];
  /** RPC names observed in code/OpenAPI; execute privileges are unverified. */
  readonly rpcEndpoints?: readonly string[];
  /** Website-level security findings (headers, exposed files, CORS, secrets). */
  readonly webFindings?: readonly WebFinding[];
  /** Summary of the REA deep scan, when it was run. */
  readonly deepScan?: DeepScanInfo;
  /** True when a Supabase backend was detected and probed. */
  readonly supabaseChecked?: boolean;
  /** Failed requested checks. Expected discovery limitations are recorded separately. */
  readonly incomplete?: boolean;
  readonly coverageNotes?: readonly string[];
  readonly cleanupWarnings?: readonly string[];
  /** Non-fatal problems (tables that errored, inconclusive probes). */
  readonly notes: readonly string[];
}
