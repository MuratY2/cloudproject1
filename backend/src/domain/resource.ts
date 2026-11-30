import type { DetectedKey } from './exposure.js';
import type { WebFinding } from './finding.js';

export type BackendKind = 'supabase' | 'rest' | 'firebase-rtdb' | 'firestore';
export interface BackendConnection {
  readonly id: string;
  readonly kind: BackendKind;
  readonly origin: string;
  readonly capabilities: { discover: boolean; anonymousRead: boolean; sample: boolean; paginate: boolean; repeat: boolean; compareRoles: boolean };
  readonly limitation: string;
}
export interface RequestEvidence {
  readonly source: 'code' | 'network' | 'owner';
  readonly location: string;
  readonly request: string;
  readonly status: number | null;
}
export interface DataResource {
  readonly id: string;
  readonly connectionId: string;
  readonly name: string;
  readonly backend: BackendKind;
  readonly anonymous: 'not-tested' | 'readable' | 'empty' | 'denied' | 'rate-limited' | 'unknown';
  readonly rowCount: number | null;
  readonly columns: readonly string[];
  readonly evidence: readonly RequestEvidence[];
  readonly pagination: 'offset' | 'cursor' | 'response-link' | 'unsupported';
}
/** Never serialized in a report. URLs retain exact query values, scoped to the active scan. */
export interface PrivateResource {
  readonly public: DataResource;
  readonly url: string;
  readonly headers: Readonly<Record<string,string>>;
  readonly approvedOrigin: string;
}
export interface ReadResult {
  readonly outcome: 'readable' | 'empty' | 'denied' | 'rate-limited' | 'budget-exhausted' | 'cancelled' | 'unknown';
  readonly rows: readonly Record<string,unknown>[];
  readonly columns: readonly string[];
  readonly total: number | null;
  readonly next: string | null;
  readonly bytes: number;
  readonly status: number | null;
  readonly retryAfter: string | null;
  readonly durationMs: number;
  readonly detail: string;
  readonly findings: readonly WebFinding[];
  readonly keys: readonly DetectedKey[];
}
