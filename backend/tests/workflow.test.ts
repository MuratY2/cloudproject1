import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { request } from 'node:http';
import { createAuditServer } from '../src/server/server.js';
import { LocalTokenAuthenticator } from '../src/server/auth.js';
import { MemoryScanStore } from '../src/server/store.js';
import { runSupabaseAudit } from '../src/app/audit.js';
import { recordAuthorization } from '../src/app/authorization.js';
import { reportExitCode } from '../src/report/status.js';
import { close, listen, PUBLIC_KEY, runNode, startFixture } from './fixture-server.js';

let fixture: Awaited<ReturnType<typeof startFixture>>;
let dashboard: ReturnType<typeof createAuditServer>;
let dashboardOrigin: string;
const token = 'a'.repeat(64);
beforeAll(async () => {
  fixture = await startFixture();
  dashboard = createAuditServer({ auth: new LocalTokenAuthenticator(token), allowedOrigins: [], loopbackOnly: true, store: new MemoryScanStore() });
  dashboardOrigin = await listen(dashboard);
});
afterAll(async () => { await close(dashboard); await close(fixture.server); });
const post = (route: string, body: unknown, extra: Record<string, string> = {}) => fetch(dashboardOrigin + route, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token, ...extra }, body: JSON.stringify(body),
});
const scan = () => post('/api/audit', { url: fixture.origin, restUrl: fixture.origin + '/rest/v1', anonKey: PUBLIC_KEY, seedCommonTables: false });

describe('CLI and dashboard against an owned HTTP fixture', () => {
  it.each([
    ['source CLI', 'node_modules/tsx/dist/cli.mjs', 'src/cli/main.ts'],
    ['packaged launcher', 'bin/baas-auditor.mjs'],
  ])('%s actually executes its scan and emits complete table results', async (_name, ...entry) => {
    const run = await runNode([...entry, fixture.origin, '--rest-url', fixture.origin + '/rest/v1', '--anon-key', PUBLIC_KEY, '--no-seed-common', '--json']);
    expect(run.stderr).toBe(''); expect(run.code).toBe(1);
    const report = JSON.parse(run.stdout);
    expect(report.tableResults.map((t: { table: string; status: string }) => [t.table, t.status])).toEqual([
      ['blocked', 'denied'], ['empty', 'no-visible-rows'], ['profiles', 'readable'], ['uncertain', 'unknown'],
    ]);
    expect(report.incomplete).toBe(true);
    expect(report.rpcEndpoints).toEqual(['export_records']);
    expect(report.webFindings).toBeDefined();
  });
  it('includes all tables and the full public key in the session-protected dashboard report', async () => {
    const response = await scan(); expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.report.tableResults).toHaveLength(4);
    expect(result.report.securedTables).toEqual(['blocked']);
    expect(result.backend.scanId).toBeTypeOf('string');
    expect(result.report.supabase).toEqual({ restUrl: fixture.origin,
      keys: [{ kind: 'publishable', value: PUBLIC_KEY, usedForProbing: true }] });
    expect(result.report.tableResults.map((t: { rowCount: number | null }) => t.rowCount)).toEqual([null, 0, 7, null]);
  });
  it('prints the public key and every selected name in the text CLI report', async () => {
    const run = await runNode(['bin/baas-auditor.mjs', fixture.origin, '--rest-url', fixture.origin,
      '--anon-key', PUBLIC_KEY, '--only', 'profiles,blocked,empty,missing', '--no-seed-common']);
    expect(run.stderr).toBe('');
    expect(run.stdout).toContain(PUBLIC_KEY);
    expect(run.stdout).toContain('profiles: readable · count 7');
    expect(run.stdout).toContain('blocked: denied · count unknown');
    expect(run.stdout).toContain('empty: no-visible-rows · count 0');
    expect(run.stdout).toContain('missing: not-found · count unknown');
  });
  it('only fetches actual rows through an explicit preview tied to the current scan', async () => {
    const before = fixture.requests.length;
    const result = await (await scan()).json();
    const scanRequests = fixture.requests.slice(before);
    expect(scanRequests.filter(r => r.path.startsWith('/rest/v1/') && r.path !== '/rest/v1/').every(r => r.path.includes('limit=0'))).toBe(true);
    const response = await post('/api/rows', { scanId: result.backend.scanId, table: 'profiles' });
    expect(response.status).toBe(200);
    const fetched = await response.json();
    expect(fetched.rows).toHaveLength(5);
    expect(fetched.rows[0]).toEqual({ id: 1, email: 'fixture@example.invalid' });
    const page = await (await post('/api/rows', { scanId: result.backend.scanId, table: 'profiles', limit: 3, offset: 5 })).json();
    expect(page.rows.map((r: { id: number }) => r.id)).toEqual([6, 7]);
    expect(page.stats).toMatchObject({ requested: 3, returned: 2, offset: 5, nextOffset: 7, exhausted: true, upstreamRequests: 1 });
    for (const bad of [{ limit: 0 }, { limit: 10001 }, { limit: '25' }, { offset: -1 }, { offset: 1.5 }]) {
      expect((await post('/api/rows', { scanId: result.backend.scanId, table: 'profiles', ...bad })).status).toBe(400);
    }
    expect((await post('/api/rows', { scanId: result.backend.scanId, table: 'blocked', limit: 5 })).status).toBe(409);
    expect((await post('/api/rows', { scanId: result.backend.scanId, table: 'uncertain' })).status).toBe(409);
    expect((await post('/api/rows', { scanId: result.backend.scanId, table: 'profiles', restUrl: 'https://other.invalid' })).status).toBe(400);
    await scan();
    expect((await post('/api/rows', { scanId: result.backend.scanId, table: 'profiles' })).status).toBe(409);
  });
  it('ties repeat checks to the active table and bounds input before sending one-row GETs', async () => {
    const result = await (await scan()).json();
    const payload = { scanId: result.backend.scanId, table: 'profiles', attempts: 2 };
    const before = fixture.requests.length;
    for (const bad of [{ attempts: 101 }, { attempts: 1 }, { attempts: '5' }, { attempts: null }, { restUrl: 'https://other.invalid' }, { anonKey: PUBLIC_KEY }, { limit: 100 }]) {
      expect((await post('/api/repeat-reads', { ...payload, ...bad })).status).toBe(400);
    }
    expect((await post('/api/repeat-reads', { ...payload, table: 'blocked' })).status).toBe(409);
    expect((await post('/api/repeat-reads', { ...payload, scanId: 'stale' })).status).toBe(409);
    expect((await post('/api/repeat-reads', payload, { authorization: '' })).status).toBe(401);
    expect((await post('/api/repeat-reads', payload, { Origin: 'https://attacker.invalid' })).status).toBe(403);
    expect(fixture.requests.length).toBe(before);
    const response = await post('/api/repeat-reads', payload);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ outcome: 'no-block-observed', completed: 2, succeeded: 2 });
    expect(JSON.stringify(data)).not.toContain('fixture@example.invalid');
    expect(fixture.requests.slice(before).map(r => [r.method,r.path])).toEqual([
      ['GET','/rest/v1/profiles?select=*&limit=1&offset=0'], ['GET','/rest/v1/profiles?select=*&limit=1&offset=0'],
    ]);
  });
  it('rejects cross-origin, missing-token, and non-loopback Host requests before any target request', async () => {
    const before = fixture.requests.length;
    const payload = { url: fixture.origin };
    expect((await post('/api/audit', payload, { Origin: 'https://attacker.invalid' })).status).toBe(403);
    expect((await post('/api/audit', payload, { authorization: '' })).status).toBe(401);
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(dashboardOrigin + '/api/audit', { method: 'POST',
        headers: { Host: 'attacker.invalid', 'content-type': 'application/json', authorization: 'Bearer ' + token } }, res => {
        res.resume(); resolve(res.statusCode);
      });
      req.on('error', reject); req.end(JSON.stringify(payload));
    });
    expect(status).toBe(403);
    expect(fixture.requests.length).toBe(before);
  });
  it.each([null, [], { url: 42 }, { url: 'https://fixture.invalid', reaCmd: 'arbitrary-command' }, { url: 'http://fixture.invalid', concurrency: '4' }])('rejects malformed input before scanning (%j)', async body => {
    const before = fixture.requests.length;
    expect((await post('/api/audit', body)).status).toBe(400);
    expect(fixture.requests.length).toBe(before);
  });
  it('rejects privileged/unknown manually supplied credentials before scanning the website', async () => {
    const before = fixture.requests.length;
    expect((await post('/api/audit', { url: fixture.origin, restUrl: fixture.origin, anonKey: 'REDACTED_PRIVILEGED_KEY_FIXTURE' })).status).toBe(400);
    expect(fixture.requests.length).toBe(before);
  });
  it('saves each completed scan to the signed-in user\'s history', async () => {
    const data = await (await scan()).json();
    expect(data.saved).toBe(true);
    const history = await (await fetch(dashboardOrigin + '/api/scans', { headers: { authorization: 'Bearer ' + token } })).json();
    expect(history.scans[0]).toMatchObject({ id: data.scanId, target: data.report.target, reportKey: `reports/local-user/${data.scanId}.json`, processed: null });
    const link = await (await fetch(dashboardOrigin + `/api/scans/${data.scanId}/report`, { headers: { authorization: 'Bearer ' + token } })).json();
    expect(link).toMatchObject({ ok: true, format: 'json' });
  });
  it('keeps target mutation disabled', async () => {
    const before = fixture.requests.length;
    expect((await post('/api/write-test', { restUrl: fixture.origin, anonKey: PUBLIC_KEY, table: 'profiles' })).status).toBe(410);
    expect(fixture.requests.length).toBe(before);
    expect(fixture.requests.every(r => r.method === 'GET')).toBe(true);
  });
  it('keeps unverified storage listing informational and incomplete coverage nonzero', async () => {
    const result = await runSupabaseAudit({ kind: 'supabase', source: 'cli-flag', restUrl: fixture.origin, anonKey: PUBLIC_KEY }, recordAuthorization('Owned fixture'), {
      discoveredBuckets: ['private-documents'], seedCommonTables: false,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.storageBuckets?.[0]).toMatchObject({ status: 'listable', severity: 'info' });
      expect(reportExitCode({ ...result.value, findings: [] })).toBe(1);
      expect(reportExitCode({ ...result.value, findings: [], storageBuckets: [] })).toBe(1);
    }
  });
});
