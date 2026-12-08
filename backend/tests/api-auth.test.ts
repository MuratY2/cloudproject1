import { once } from 'node:events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createPlannerServer } from '../src/server/server.js';
import { EntraAuthenticator } from '../src/server/auth.js';
import { MemoryPlannerStore } from '../src/server/store.js';

const tenantId = '11111111-2222-3333-4444-555555555555';
const clientId = '66666666-7777-8888-9999-aaaaaaaaaaaa';
const userId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
const otherUser = '11111111-2222-4777-8000-ffffffffffff';
const frontend = 'https://frontend.example.invalid';
let server: ReturnType<typeof createPlannerServer>;
let address: string;
let privateKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  server = createPlannerServer({
    auth: new EntraAuthenticator({ tenantId, clientId, keys: createLocalJWKSet({ keys: [jwk] }) }),
    allowedOrigins: [frontend],
    store: new MemoryPlannerStore(),
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const bound = server.address();
  if (!bound || typeof bound === 'string') throw new Error('Could not start the test API.');
  address = 'http://127.0.0.1:' + bound.port;
});
afterAll(async () => { if (server?.listening) { server.close(); await once(server, 'close'); } });

async function token(overrides: Record<string, unknown> = {}, options: { key?: CryptoKey; expires?: string } = {}) {
  return new SignJWT({ tid: tenantId, oid: userId, scp: 'access_as_user', ...overrides })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(String(overrides.iss ?? 'https://login.microsoftonline.com/' + tenantId + '/v2.0'))
    .setAudience(String(overrides.aud ?? clientId))
    .setIssuedAt()
    .setExpirationTime(options.expires ?? '10m')
    .sign(options.key ?? privateKey);
}

function api(path: string, access?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (access) headers.set('Authorization', 'Bearer ' + access);
  if (init.body) headers.set('Content-Type', 'application/json');
  return fetch(address + path, { ...init, headers });
}

describe('Entra-protected planner API', () => {
  it.each(['/api/tasks', '/api/tasks/unknown', '/api/exports', '/api/exports/unknown'])('requires a bearer token for %s', async path => {
    const response = await api(path);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
  });

  it.each([
    ['wrong tenant', { tid: '00000000-0000-0000-0000-000000000000' }, 403],
    ['missing scope', { scp: 'User.Read' }, 403],
    ['missing oid', { oid: undefined }, 403],
    ['wrong audience', { aud: '00000000-0000-0000-0000-000000000000' }, 401],
    ['wrong issuer', { iss: 'https://login.microsoftonline.com/common/v2.0' }, 401],
  ])('rejects a token with %s', async (_name, claims, status) => {
    expect((await api('/api/tasks', await token(claims))).status).toBe(status);
  });

  it('rejects expired tokens and tokens signed by a different key', async () => {
    expect((await api('/api/tasks', await token({}, { expires: '-5m' }))).status).toBe(401);
    expect((await api('/api/tasks', await token({}, { key: otherKey }))).status).toBe(401);
  });

  it('answers preflight only for the configured front end', async () => {
    const ok = await api('/api/tasks', undefined, { method: 'OPTIONS', headers: { Origin: frontend, 'Access-Control-Request-Method': 'PATCH' } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(frontend);
    expect(ok.headers.get('access-control-allow-methods')).toContain('PATCH');
    const bad = await api('/api/tasks', undefined, { method: 'OPTIONS', headers: { Origin: 'https://other.example.invalid' } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('keeps tasks and exports private to the signed-in user', async () => {
    const owner = await token();
    const visitor = await token({ oid: otherUser });
    expect(await (await api('/api/tasks', owner)).json()).toEqual({ tasks: [] });
    const created = await api('/api/tasks', owner, {
      method: 'POST',
      body: JSON.stringify({ title: 'Review chapter 4', subject: 'Biology', dueDate: '2026-12-12' }),
    });
    expect(created.status).toBe(201);
    const { task } = await created.json();
    expect(task.completed).toBe(false);
    expect(await (await api('/api/tasks', visitor)).json()).toEqual({ tasks: [] });
    const completion = { method: 'PATCH', body: JSON.stringify({ completed: true }) };
    expect((await api('/api/tasks/' + task.id, visitor, completion)).status).toBe(404);
    expect((await api('/api/tasks/' + task.id, owner, completion)).status).toBe(200);
    expect((await (await api('/api/tasks', owner)).json()).tasks[0].completed).toBe(true);
    const exportRequest = await api('/api/exports', owner, { method: 'POST', body: '{}' });
    expect(exportRequest.status).toBe(202);
    const { id } = await exportRequest.json();
    expect((await api('/api/exports/' + id, visitor)).status).toBe(404);
    expect(await (await api('/api/exports/' + id, owner)).json()).toMatchObject({
      status: 'ready', csv: expect.stringContaining('"Review chapter 4","Biology","2026-12-12","Done"'),
    });
  });

  it('validates tasks and exposes a public health check', async () => {
    const input = { title: 'Review', dueDate: '2026-02-31' };
    expect((await api('/api/tasks', await token(), { method: 'POST', body: JSON.stringify(input) })).status).toBe(400);
    expect(await (await api('/health')).json()).toEqual({ ok: true });
  });
});
