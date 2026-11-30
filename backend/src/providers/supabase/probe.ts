import type { Finding, TableAccessResult } from '../../domain/finding.js';
import type { IntrospectedSchema, TableInfo } from '../../domain/schema.js';
import { supabaseGet } from './http.js';

export interface ProbeOutcome {
  readonly findings: readonly Finding[];
  readonly tableResults: readonly TableAccessResult[];
  readonly notes: readonly string[];
  readonly tablesExamined: number;
  readonly discoveredViaHints: number;
  readonly securedTables: readonly string[];
  readonly filteredCount: number;
}

export interface ProbeOptions {
  readonly restUrl: string;
  readonly anonKey: string;
  readonly concurrency?: number;
  /** An explicit --only scope must never be expanded by a server hint. */
  readonly followHints?: boolean;
}

const MAX_TOTAL_PROBES = 250;
const MAX_ROUNDS = 8;
const HINT_RE = /perhaps you meant (?:the table )?'?(?:public\.)?([a-zA-Z_][a-zA-Z0-9_]*)'?/i;

/** One count-only request per table. Unknown outcomes remain unknown. */
export async function probeSchema(schema: IntrospectedSchema, options: ProbeOptions): Promise<ProbeOutcome> {
  const concurrency = Number.isInteger(options.concurrency) ? Math.max(1, Math.min(options.concurrency!, 8)) : 4;
  const findings: Finding[] = [];
  const tableResults: TableAccessResult[] = [];
  const notes: string[] = [];
  const known = new Map(schema.tables.map(t => [t.name, t]));
  let current = [...known.values()];
  let examined = 0;
  let discoveredViaHints = 0;

  for (let round = 0; round < MAX_ROUNDS && current.length && examined < MAX_TOTAL_PROBES; round++) {
    const queue = current.slice(0, MAX_TOTAL_PROBES - examined);
    const suggestions = new Set<string>();
    const workers = Array.from({ length: concurrency }, async () => {
      for (;;) {
        const table = queue.shift();
        if (!table) break;
        examined++;
        const { result, suggestion } = await probeTable(table, options);
        tableResults.push(result);
        // Count-only observations belong to Data access. No vulnerability is established.
        if (result.status === 'unknown') notes.push(`${table.name}: ${result.detail}`);
        if (suggestion && options.followHints !== false) suggestions.add(suggestion);
      }
    });
    await Promise.all(workers);
    current = [];
    for (const name of suggestions) {
      if (known.has(name)) continue;
      const table: TableInfo = { name, columns: [], methods: [] };
      known.set(name, table);
      discoveredViaHints++;
      current.push(table);
    }
  }

  const completed = new Set(tableResults.map(r => r.table));
  for (const table of known.values()) {
    if (!completed.has(table.name)) tableResults.push(access(table, 'not-probed', null, 'Probe limit reached; this table was not checked.'));
  }
  const skipped = tableResults.filter(r => r.status === 'not-probed').length;
  if (skipped) notes.push(`${skipped} candidate(s) were not checked because the probe/round limit was reached.`);
  tableResults.sort((a, b) => a.table.localeCompare(b.table));
  findings.sort((a, b) => a.table.localeCompare(b.table));
  return { findings, tableResults, notes, tablesExamined: examined, discoveredViaHints,
    securedTables: tableResults.filter(r => r.status === 'denied').map(r => r.table),
    filteredCount: tableResults.filter(r => r.status === 'no-visible-rows').length };
}

function access(table: TableInfo, status: TableAccessResult['status'], rowCount: number | null, detail: string): TableAccessResult {
  return { table: table.name, status, rowCount, columns: table.columns.map(c => c.name), detail };
}

async function probeTable(table: TableInfo, options: ProbeOptions): Promise<{ result: TableAccessResult; suggestion: string | null }> {
  const url = `${options.restUrl}/rest/v1/${encodeURIComponent(table.name)}?select=*&limit=0`;
  const response = await supabaseGet(url, { anonKey: options.anonKey,
    headers: { Prefer: 'count=exact', Range: '0-0', 'Range-Unit': 'items' } });
  if (!response.ok) return { result: access(table, 'unknown', null, response.error.detail), suggestion: null };
  const { status, headers, bodyText } = response.value;
  let result: TableAccessResult;
  let suggestion: string | null = null;
  if (status === 401 || status === 403) {
    let code: unknown;
    try { code = (JSON.parse(bodyText) as Record<string, unknown>)?.['code']; } catch { /* no structured reason */ }
    result = code === '42501'
      ? access(table, 'denied', null, `Permission denied to the anonymous request (HTTP ${status}); RLS configuration is not known.`)
      : access(table, 'unknown', null, `HTTP ${status}: authentication or authorization failed; table protection is unverified.`);
  } else if (status >= 200 && status < 300) {
    try {
      const body: unknown = JSON.parse(bodyText || '[]');
      if (!Array.isArray(body) || body.length !== 0) throw new Error('Unexpected body');
    } catch {
      return { result: access(table, 'unknown', null, 'Count-only response was not an empty row array; its count is unverified.'), suggestion: null };
    }
    const count = parseCount(headers.get('content-range'));
    result = count === null
      ? access(table, 'unknown', null, 'API accepted the count-only query but did not disclose a valid exact count. No row data was fetched.')
      : count > 0
        ? access(table, 'readable', count, `${count} row(s) visible to the anonymous role. Public access may be intentional; review the data and policies.`)
        : access(table, 'no-visible-rows', 0, 'No rows visible now. The table may be empty or filtered by RLS; its policy is unverified.');
  } else if (status === 404) {
    suggestion = bodyText.match(HINT_RE)?.[1] ?? null;
    result = access(table, 'not-found', null, 'Not found in the anonymous API schema; existence and protection are not established.');
  } else {
    result = access(table, 'unknown', null, `Unexpected HTTP ${status}; access is unverified.`);
  }
  return { result, suggestion };
}

function parseCount(contentRange: string | null): number | null {
  const match = contentRange?.match(/^(?:\*|\d+-\d+)\/(\d+)$/);
  if (!match) return null;
  const count = Number(match[1]);
  return Number.isSafeInteger(count) ? count : null;
}
