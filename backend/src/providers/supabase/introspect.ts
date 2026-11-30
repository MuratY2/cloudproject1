import { type AuditError, err, ok, type Result } from '../../domain/result.js';
import type { ColumnInfo, IntrospectedSchema, TableInfo } from '../../domain/schema.js';
import { supabaseGet } from './http.js';

/**
 * PostgREST publishes an OpenAPI (Swagger 2.0) document at the REST root.
 * This is the owning boundary for "what the API advertises": we parse it once
 * here and hand structured tables/columns downstream. Nothing else re-parses
 * the raw document.
 *
 * Note: the schema being advertised is not itself a vulnerability — it is the
 * intended, documented API surface. It only tells us which tables to probe.
 */
export async function introspectSchema(
  restUrl: string,
  anonKey: string,
): Promise<Result<IntrospectedSchema, AuditError>> {
  // The OpenAPI schema document lives at the REST base (/rest/v1/), not the
  // project origin. restUrl is the project origin; build the REST root here.
  const origin = restUrl.replace(/\/+$/, '');
  const root = /\/rest\/v1\/?$/.test(origin) ? `${origin.replace(/\/$/, '')}/` : `${origin}/rest/v1/`;
  const response = await supabaseGet(root, { anonKey });
  if (!response.ok) return response;

  const { status, bodyText } = response.value;
  if (status === 401 || status === 403) {
    // Common on newer projects: the schema endpoint is restricted to
    // service_role. Not a failure of the target — just means we fall back to
    // probing known table names instead of enumerating them here.
    return err({ kind: 'not-supabase', detail: `schema endpoint returned ${status} (likely service_role-only); cannot enumerate tables via OpenAPI` });
  }
  if (status < 200 || status >= 300) {
    return err({ kind: 'schema-parse', detail: `schema endpoint returned HTTP ${status}; enumeration unavailable` });
  }

  let doc: unknown;
  try {
    doc = JSON.parse(bodyText);
  } catch {
    return err({ kind: 'not-supabase', detail: 'REST root did not return JSON — endpoint may not be PostgREST/Supabase' });
  }

  return parseOpenApi(doc);
}

function parseOpenApi(doc: unknown): Result<IntrospectedSchema, AuditError> {
  if (typeof doc !== 'object' || doc === null) {
    return err({ kind: 'schema-parse', detail: 'OpenAPI document is not an object' });
  }
  const record = doc as Record<string, unknown>;
  const definitions = record['definitions'];
  const paths = record['paths'];
  if (record['swagger'] !== '2.0' && typeof record['openapi'] !== 'string') {
    return err({ kind: 'schema-parse', detail: 'REST root did not advertise an OpenAPI document' });
  }

  const methodsByTable = extractMethods(paths);
  const tables: TableInfo[] = [];

  const defs = typeof definitions === 'object' && definitions !== null && !Array.isArray(definitions)
    ? definitions as Record<string, unknown> : {};
  for (const tableName of new Set([...Object.keys(defs), ...methodsByTable.keys()])) {
    const defUnknown = defs[tableName];
    const columns = extractColumns(defUnknown);
    tables.push({
      name: tableName,
      columns,
      methods: methodsByTable.get(tableName) ?? [],
    });
  }
  const rpcs = typeof paths === 'object' && paths !== null
    ? Object.keys(paths).filter(p => p.startsWith('/rpc/')).map(p => p.slice(5)) : [];

  const apiVersion = readSwaggerVersion(record);
  tables.sort((a, b) => a.name.localeCompare(b.name));
  return ok(apiVersion === undefined ? { tables, rpcs } : { tables, rpcs, apiVersion });
}

function extractColumns(defUnknown: unknown): ColumnInfo[] {
  if (typeof defUnknown !== 'object' || defUnknown === null) return [];
  const properties = (defUnknown as Record<string, unknown>)['properties'];
  if (typeof properties !== 'object' || properties === null) return [];

  const columns: ColumnInfo[] = [];
  for (const [colName, propUnknown] of Object.entries(properties as Record<string, unknown>)) {
    const prop = (propUnknown ?? {}) as Record<string, unknown>;
    const column: ColumnInfo = {
      name: colName,
      type: typeof prop['type'] === 'string' ? (prop['type'] as string) : 'unknown',
      ...(typeof prop['format'] === 'string' ? { format: prop['format'] as string } : {}),
      ...(typeof prop['description'] === 'string' ? { description: prop['description'] as string } : {}),
    };
    columns.push(column);
  }
  return columns;
}

/** Map each table path (e.g. "/profiles") to the HTTP methods it advertises. */
function extractMethods(paths: unknown): Map<string, string[]> {
  const result = new Map<string, string[]>();
  if (typeof paths !== 'object' || paths === null) return result;
  for (const [path, verbsUnknown] of Object.entries(paths as Record<string, unknown>)) {
    if (!path.startsWith('/') || path === '/') continue;
    const table = path.slice(1);
    if (table.includes('/')) continue;
    if (typeof verbsUnknown !== 'object' || verbsUnknown === null) continue;
    const verbs = Object.keys(verbsUnknown as Record<string, unknown>).map((v) => v.toUpperCase());
    result.set(table, verbs);
  }
  return result;
}

function readSwaggerVersion(record: Record<string, unknown>): string | undefined {
  const info = record['info'];
  if (typeof info === 'object' && info !== null) {
    const version = (info as Record<string, unknown>)['version'];
    if (typeof version === 'string') return version;
  }
  return undefined;
}
