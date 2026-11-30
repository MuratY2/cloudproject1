import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeSchema } from './probe.js';
import { runSupabaseAudit } from '../../app/audit.js';
import { recordAuthorization } from '../../app/authorization.js';

const key = 'sb_publishable_fixture_public_key_123456';
const options = { restUrl: 'https://fixture.invalid', anonKey: key, concurrency: 1 };
const table = (name: string) => ({ name, columns: [], methods: [] });
afterEach(() => vi.unstubAllGlobals());

describe('count-only access and coverage', () => {
  it.each(['*/7', '0-0/7'])('records a positive exact count (%s) without fetching rows', async range => {
    const fetch = vi.fn(async () => new Response('[]', { headers: { 'content-range': range } }));
    vi.stubGlobal('fetch', fetch);
    const report = await probeSchema({ tables: [table('profiles')] }, options);
    expect(report.tableResults[0]).toMatchObject({ status: 'readable', rowCount: 7 });
    expect(report.findings).toHaveLength(0);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toContain('limit=0');
  });
  it('does not call an empty table protected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { headers: { 'content-range': '*/0' } })));
    const report = await probeSchema({ tables: [table('profiles')] }, options);
    expect(report.tableResults[0]?.status).toBe('no-visible-rows');
    expect(report.securedTables).toEqual([]);
  });
  it.each([null, '*/unknown', '*/9junk', '*/-1', '*/9007199254740992'])('keeps absent/malformed counts unknown (%s)', async range => {
    const fetch = vi.fn(async () => new Response('[]', { headers: range ? { 'content-range': range } : {} }));
    vi.stubGlobal('fetch', fetch);
    const report = await probeSchema({ tables: [table('profiles')] }, options);
    expect(report.tableResults[0]?.status).toBe('unknown');
    expect(report.securedTables).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 429, 500, 503])('preserves an unverified HTTP %i response', async status => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('upstream error', { status })));
    expect((await probeSchema({ tables: [table('profiles')] }, options)).tableResults[0]?.status).toBe('unknown');
  });
  it('distinguishes a Postgres permission denial from invalid credentials', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"code":"42501"}', { status: 403 })));
    expect((await probeSchema({ tables: [table('profiles')] }, options)).securedTables).toEqual(['profiles']);
  });
  it('preserves a network failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('connection reset'); }));
    const report = await probeSchema({ tables: [table('profiles')] }, options);
    expect(report.tableResults[0]).toMatchObject({ status: 'unknown', detail: 'connection reset' });
  });
  it('does not trust a count header on an unexpected response body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"error":"proxy response"}', { headers: { 'content-range': '*/7' } })));
    expect((await probeSchema({ tables: [table('profiles')] }, options)).tableResults[0]?.status).toBe('unknown');
  });
  it('does not expand an explicit table scope using server hints', async () => {
    const fetch = vi.fn(async () => new Response("Perhaps you meant the table 'public.secret_profiles'", { status: 404 }));
    vi.stubGlobal('fetch', fetch);
    const report = await probeSchema({ tables: [table('profiles')] }, { ...options, followHints: false });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(report.tableResults.map(t => t.table)).toEqual(['profiles']);
  });
  it('reports every name skipped by the probe cap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { headers: { 'content-range': '*/0' } })));
    const report = await probeSchema({ tables: Array.from({ length: 253 }, (_, i) => table(`table_${i}`)) }, options);
    expect(report.tablesExamined).toBe(250);
    expect(report.tableResults).toHaveLength(253);
    expect(report.tableResults.filter(t => t.status === 'not-probed')).toHaveLength(3);
    expect(report.notes.join(' ')).toContain('limit');
  });
});

describe('schema discovery and selected names', () => {
  it('keeps blocked enumeration as a coverage limit when selected table checks succeed', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/rest/v1/')
      ? new Response('{}', { status: 403 }) : new Response('[]', { headers: { 'content-range': '*/0' } })));
    const result = await runSupabaseAudit({ kind: 'supabase', source: 'recon', ...options }, recordAuthorization('Owned fixture'), { onlyTables: ['profiles'] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.incomplete).toBe(false);
      expect(result.value.coverageNotes?.join(' ')).toContain('enumeration');
    }
  });
  it('still checks discovered Storage and lists RPC names when no tables are advertised', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/rest/v1/')
      ? new Response('{"swagger":"2.0","definitions":{},"paths":{"/rpc/export_data":{"post":{}}}}')
      : new Response('[{"name":"fixture-document.pdf"}]')));
    const result = await runSupabaseAudit({ kind: 'supabase', source: 'recon', ...options }, recordAuthorization('Owned fixture'), {
      seedCommonTables: false, discoveredBuckets: ['private-documents'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.storageBuckets?.[0]).toMatchObject({ status: 'listable', severity: 'info' });
      expect(result.value.rpcEndpoints).toEqual(['export_data']);
      expect(result.value.incomplete).toBe(true);
    }
  });
  it('cannot claim a complete database overview when no names were found or selected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"swagger":"2.0","definitions":{},"paths":{}}')));
    const result = await runSupabaseAudit({ kind: 'supabase', source: 'recon', ...options }, recordAuthorization('Owned fixture'), { seedCommonTables: false });
    expect(result.ok && result.value.incomplete).toBe(true);
  });
  it('retains code-discovered names even when the advertised schema is partial', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/rest/v1/')
      ? new Response(JSON.stringify({ swagger: '2.0', definitions: { products: { properties: {} } }, paths: { '/products': { get: {} }, '/rpc/export_data': { post: {} } } }))
      : new Response('[]', { headers: { 'content-range': '*/5' } })));
    const result = await runSupabaseAudit({ kind: 'supabase', source: 'recon', ...options }, recordAuthorization('Fixture I own'), {
      discoveredTables: ['profiles'], checkStorage: false,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.tableResults.map(t => t.table)).toEqual(['products', 'profiles']);
      expect(result.value.rpcEndpoints).toEqual(['export_data']);
    }
  });
  it('probes --only names absent from the schema and normalizes /rest/v1 input', async () => {
    const fetch = vi.fn(async (url: string) => url.endsWith('/rest/v1/')
      ? new Response('{"swagger":"2.0","definitions":{"products":{}},"paths":{}}')
      : new Response('[]', { headers: { 'content-range': '*/0' } }));
    vi.stubGlobal('fetch', fetch);
    const result = await runSupabaseAudit({ kind: 'supabase', source: 'cli-flag', restUrl: options.restUrl + '/rest/v1', anonKey: key }, recordAuthorization('Fixture'), { onlyTables: ['profiles'] });
    expect(result.ok && result.value.tableResults.map(t => t.table)).toEqual(['profiles']);
    expect(fetch.mock.calls.map(c => c[0])).toEqual(['https://fixture.invalid/rest/v1/', 'https://fixture.invalid/rest/v1/profiles?select=*&limit=0']);
  });
});
