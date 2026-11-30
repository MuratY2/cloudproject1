import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { createAuditServer } from '../src/server/server.js';
import { EntraAuthenticator } from '../src/server/auth.js';
import { MemoryScanStore } from '../src/server/store.js';
import { close, listen } from './fixture-server.js';

const tenantId = '11111111-2222-3333-4444-555555555555';
const clientId = '66666666-7777-8888-9999-aaaaaaaaaaaa';
const userId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
const frontend = 'https://frontend.example.invalid';
let server: ReturnType<typeof createAuditServer>;
let address: string;
let privateKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
  server = createAuditServer({
    auth: new EntraAuthenticator({ tenantId, clientId, keys: createLocalJWKSet({ keys: [jwk] }) }),
    allowedOrigins: [frontend],
    store: new MemoryScanStore(),
  });
  address = await listen(server);
});
afterAll(async () => { await close(server); });

async function token(overrides: Record<string, unknown> = {}, options: { key?: CryptoKey; expires?: string } = {}) {
  return new SignJWT({ tid: tenantId, oid: userId, scp: 'access_as_user', name: 'Test User', preferred_username: 'test@example.invalid', ...overrides })
    .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
    .setIssuer(String(overrides['iss'] ?? `https://login.microsoftonline.com/${tenantId}/v2.0`))
    .setAudience(String(overrides['aud'] ?? clientId))
    .setIssuedAt()
    .setExpirationTime(options.expires ?? '10m')
    .sign(options.key ?? privateKey);
}
const get = (path: string, headers: Record<string, string> = {}) => fetch(address + path, { headers });

describe('Entra-protected API', () => {
  it.each(['/api/me', '/api/scans', '/api/scans/' + 'a'.repeat(32) + '/report'])('requires a bearer token for %s', async path => {
    const response = await get(path);
    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe('Bearer');
  });
  it('requires a bearer token before any scan route', async () => {
    const response = await fetch(address + '/api/audit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(401);
  });
  it('accepts a valid token and returns only display identity', async () => {
    const response = await get('/api/me', { authorization: 'Bearer ' + await token() });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, user: { name: 'Test User', username: 'test@example.invalid' }, history: true });
  });
  it.each([
    ['wrong tenant claim', { tid: '00000000-0000-0000-0000-000000000000' }, 403],
    ['missing scope', { scp: 'User.Read' }, 403],
    ['missing oid', { oid: undefined }, 403],
    ['wrong audience', { aud: '00000000-0000-0000-0000-000000000000' }, 401],
    ['wrong issuer', { iss: 'https://login.microsoftonline.com/common/v2.0' }, 401],
  ])('rejects a token with %s', async (_name, claims, status) => {
    expect((await get('/api/me', { authorization: 'Bearer ' + await token(claims) })).status).toBe(status);
  });
  it('rejects expired tokens and tokens signed by another key', async () => {
    expect((await get('/api/me', { authorization: 'Bearer ' + await token({}, { expires: '-5m' }) })).status).toBe(401);
    expect((await get('/api/me', { authorization: 'Bearer ' + await token({}, { key: otherKey }) })).status).toBe(401);
  });
  it('answers CORS preflight only for the configured front end', async () => {
    const ok = await fetch(address + '/api/audit', { method: 'OPTIONS', headers: { Origin: frontend, 'Access-Control-Request-Method': 'POST' } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(frontend);
    expect(ok.headers.get('access-control-allow-headers')).toContain('authorization');
    const bad = await fetch(address + '/api/audit', { method: 'OPTIONS', headers: { Origin: 'https://attacker.invalid' } });
    expect(bad.status).toBe(403);
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });
  it('rejects valid tokens sent from another origin', async () => {
    expect((await get('/api/me', { authorization: 'Bearer ' + await token(), Origin: 'https://attacker.invalid' })).status).toBe(403);
  });
  it('returns an empty history and 404 for unknown reports', async () => {
    const auth = { authorization: 'Bearer ' + await token() };
    expect(await (await get('/api/scans', auth)).json()).toEqual({ ok: true, scans: [] });
    expect((await get('/api/scans/' + 'a'.repeat(32) + '/report', auth)).status).toBe(404);
    expect((await get('/api/scans/not-an-id/report', auth)).status).toBe(400);
  });
  it('provides public health/robots responses with no API data', async () => {
    const health = await get('/health');
    expect(health.status).toBe(200); expect(await health.json()).toEqual({ ok: true });
    expect(await (await get('/robots.txt')).text()).toBe('User-agent: *\nDisallow: /\n');
  });
  it('refuses invalid Entra configuration', () => {
    expect(() => new EntraAuthenticator({ tenantId: '', clientId })).toThrow();
    expect(() => new EntraAuthenticator({ tenantId, clientId: 'not-a-guid' })).toThrow();
  });
});
