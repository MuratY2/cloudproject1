import type { AuditReport, StorageBucketResult } from '../domain/finding.js';
import { type AuditError, type Result, err, ok } from '../domain/result.js';
import type { TableInfo } from '../domain/schema.js';
import type { Authorization, SupabaseTarget } from '../domain/target.js';
import { COMMON_TABLE_NAMES } from '../providers/supabase/common-tables.js';
import { introspectSchema } from '../providers/supabase/introspect.js';
import { probeSchema } from '../providers/supabase/probe.js';
import { probeStorageBuckets } from '../providers/supabase/storage.js';
import { normalizeSupabaseOrigin, validateAnonymousKey } from '../providers/supabase/target.js';

export interface AuditOptions {
  readonly concurrency?: number;
  /** Optional allow/deny list of table names to probe. */
  readonly onlyTables?: readonly string[];
  /** Table names observed during recon, used when the schema can't be enumerated. */
  readonly discoveredTables?: readonly string[];
  /** Seed probing with a common-table name list when the schema is locked (default true). */
  readonly seedCommonTables?: boolean;
  /** Storage bucket names observed during recon. */
  readonly discoveredBuckets?: readonly string[];
  /** RPC function names observed during recon. */
  readonly discoveredRpcs?: readonly string[];
  /** Probe storage buckets for anonymous listing (default true). */
  readonly checkStorage?: boolean;
}

/**
 * Application workflow: authorization is already recorded by the caller. We
 * introspect the advertised schema, then run one count-only probe per table,
 * and assemble a report. Provider-specific logic stays in providers/.
 */
export async function runSupabaseAudit(
  target: SupabaseTarget,
  authorization: Authorization,
  options: AuditOptions = {},
): Promise<Result<AuditReport, AuditError>> {
  const scope = validateAuditScope(options);
  if (!scope.ok) return scope;
  const auth = assertAuthorized(authorization);
  if (!auth.ok) return auth;
  const origin = normalizeSupabaseOrigin(target.restUrl);
  if (!origin.ok) return origin;
  const key = validateAnonymousKey(target.anonKey);
  if (!key.ok) return key;
  target = { ...target, restUrl: origin.value, anonKey: key.value };
  const startedAt = new Date().toISOString();
  const extraNotes: string[] = [];

  const schemaResult = await introspectSchema(target.restUrl, target.anonKey);

  let selected: readonly TableInfo[];
  let tablesTotal: number;

  if (schemaResult.ok && schemaResult.value.tables.length > 0) {
    // A schema can be partial. Keep code-discovered and explicitly selected names too.
    const byName = new Map(schemaResult.value.tables.map(t => [t.name, t]));
    for (const name of dedupe([...(options.discoveredTables ?? []), ...(options.onlyTables ?? [])])) {
      if (!byName.has(name)) byName.set(name, { name, columns: [], methods: [] });
    }
    const allTables = [...byName.values()];
    tablesTotal = allTables.length;
    selected = options.onlyTables ? allTables.filter((t) => options.onlyTables!.includes(t.name)) : allTables;
  } else {
    // Schema can't be enumerated (endpoint blocked, or no tables advertised).
    // Build a candidate list to probe. If the caller named tables with --only,
    // respect that exclusively. Otherwise combine names observed in the app's
    // code with a common-table discovery seed. The seed never produces findings
    // on its own — only tables the anon role actually reads are reported; the
    // rest serve to elicit server-confirmed existence and 404 hints.
    const seed = options.seedCommonTables === false ? [] : COMMON_TABLE_NAMES;
    const candidates = options.onlyTables?.length
      ? dedupe(options.onlyTables)
      : dedupe([...(options.discoveredTables ?? []), ...seed]);
    const reason = schemaResult.ok ? 'schema endpoint advertised no tables' : schemaResult.error.detail;
    const sourceDesc = options.onlyTables?.length
      ? 'your --only list'
      : "the app's code plus a common-table discovery seed";
    extraNotes.push(
      `Table enumeration unavailable (${reason}). Selected ${candidates.length} candidate name(s) from ${sourceDesc}; columns are unknown. Sensitivity is inferred from names. See every probe outcome in the overview and verify flagged tables manually.`,
    );
    selected = candidates.map((name) => ({ name, columns: [], methods: [] }));
    tablesTotal = candidates.length;
  }

  const probe = await probeSchema(
    { tables: selected },
    {
      restUrl: target.restUrl,
      anonKey: target.anonKey,
      followHints: options.onlyTables === undefined,
      ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
    },
  );

  if (probe.discoveredViaHints > 0) {
    extraNotes.push(
      `Discovered ${probe.discoveredViaHints} additional name(s) from PostgREST hints. See their probe outcomes; any skipped checks remain explicit.`,
    );
  }
  if (probe.filteredCount > 0) {
    extraNotes.push(
      `${probe.filteredCount} table(s) returned an exact count of 0. They may be empty or RLS-filtered; policy protection is unverified.`,
    );
  }

  // Storage: check buckets for anonymous object listing (read-only).
  let storageBuckets: StorageBucketResult[] = [];
  if (options.checkStorage !== false && options.onlyTables === undefined) {
    storageBuckets = await probeStorageBuckets(
      target.restUrl,
      target.anonKey,
      options.discoveredBuckets ?? [],
      options.seedCommonTables !== false,
    );
  }

  const rpcEndpoints = dedupe([...(options.discoveredRpcs ?? []), ...(schemaResult.ok ? schemaResult.value.rpcs ?? [] : [])]);
  if (rpcEndpoints.length > 0) {
    extraNotes.push(
      `${rpcEndpoints.length} RPC name(s) were observed in code or advertised by OpenAPI. Review execute grants and SECURITY DEFINER behavior; this tool does not execute them or establish anonymous callability.`,
    );
  }

  const report: AuditReport = {
    target: target.originUrl ?? target.restUrl,
    authorizationBasis: authorization.basis,
    startedAt,
    finishedAt: new Date().toISOString(),
    tablesExamined: probe.tablesExamined,
    // In fallback mode there is no advertised total; the examined set is the universe we looked at.
    tablesTotal: options.onlyTables ? selected.length : Math.max(tablesTotal, probe.tableResults.length),
    findings: probe.findings,
    tableResults: probe.tableResults,
    securedTables: probe.securedTables,
    incomplete: selected.length === 0 || probe.tableResults.some(r => r.status === 'unknown' || r.status === 'not-probed') || storageBuckets.some(b => b.status === 'unknown'),
    coverageNotes: !schemaResult.ok || schemaResult.value.tables.length === 0
      ? ['Table enumeration is unavailable. Results cover selected names only; other tables may exist.'] : [],
    ...(storageBuckets.length > 0 ? { storageBuckets } : {}),
    ...(rpcEndpoints.length > 0 ? { rpcEndpoints } : {}),
    notes: [...extraNotes, ...probe.notes],
  };
  return ok(report);
}

function dedupe(names: readonly string[]): string[] {
  return [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 0))];
}

export function validateAuditScope(options: { concurrency?: number; onlyTables?: readonly string[] }): Result<void, AuditError> {
  if (options.concurrency !== undefined && (!Number.isInteger(options.concurrency) || options.concurrency < 1 || options.concurrency > 8)) {
    return err({ kind: 'not-supabase', detail: 'Concurrency must be an integer from 1 to 8.' });
  }
  if (options.onlyTables !== undefined && (!options.onlyTables.length || options.onlyTables.some(t => !t.trim() || t.length > 128))) {
    return err({ kind: 'not-supabase', detail: 'Only-tables scope must contain non-empty table names of at most 128 characters.' });
  }
  return ok(undefined);
}

/** Core guard: refuse to probe without recorded authorization context. */
export function assertAuthorized(auth: Authorization | null): Result<Authorization, AuditError> {
  if (!auth || auth.confirmed !== true || typeof auth.basis !== 'string' || !auth.basis.trim()) {
    return err({ kind: 'unauthorized-target', detail: 'No authorization recorded; aborting before any probe.' });
  }
  return ok(auth);
}
