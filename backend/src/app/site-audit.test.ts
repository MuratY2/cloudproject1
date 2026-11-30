import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSiteAudit } from './site-audit.js';
import { reportExitCode } from '../report/status.js';

afterEach(() => vi.unstubAllGlobals());
describe('shared website workflow', () => {
  it('reports a privileged client key as a credential match without using it to probe the backend', async () => {
    const jwt = [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'), Buffer.from('{"role":"service_role"}').toString('base64url'), 'fixture_signature'].join('.');
    const fetch = vi.fn(async (url: string) => {
      const path = new URL(url).pathname;
      const body = path === '/' ? '<html><script src="/app.js"></script></html>'
        : path === '/app.js' ? `const url='https://fixture.supabase.co'; const key='${jwt}';` : '{}';
      return new Response(body, { status: path === '/' || path === '/app.js' ? 200 : 404, headers: { 'content-type': path === '/' ? 'text/html' : 'application/javascript' } });
    });
    vi.stubGlobal('fetch', fetch);
    const result = await runSiteAudit('https://site.invalid');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.backend).toBeNull();
      expect(result.value.report.webFindings?.some(f => f.severity === 'high' && f.category === 'secrets')).toBe(true);
      expect(reportExitCode(result.value.report)).toBe(2);
      expect(result.value.report.supabase).toEqual({ restUrl: 'https://fixture.supabase.co',
        keys: [{ kind: 'service_role', value: jwt, usedForProbing: false }] });
    }
    expect(fetch.mock.calls.every(([url]) => new URL(url).hostname === 'site.invalid')).toBe(true);
  });
  it('displays all deduplicated discovered keys but probes only with the selected public key', async () => {
    const publicKey = 'sb_publishable_fixture_public_key_123456';
    const secret = 'REDACTED_PRIVILEGED_KEY_FIXTURE';
    const fetch = vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'fixture.supabase.co') {
        expect(new Headers(init?.headers).get('apikey')).toBe(publicKey);
        return new Response('[]', { headers: { 'content-range': '*/0' } });
      }
      return new Response(url.pathname === '/' ? '<script src="/app.js"></script>' : url.pathname === '/app.js'
        ? `https://fixture.supabase.co ${publicKey} ${secret} ${publicKey} db.from('profiles')` : '{}',
        { status: url.pathname === '/' || url.pathname === '/app.js' ? 200 : 404 });
    });
    vi.stubGlobal('fetch', fetch);
    const result = await runSiteAudit('https://site.invalid', { onlyTables: ['profiles'] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.report.supabase?.keys).toEqual([
        { kind: 'publishable', value: publicKey, usedForProbing: true },
        { kind: 'secret', value: secret, usedForProbing: false },
      ]);
      expect(result.value.report.tableResults[0]).toMatchObject({ table: 'profiles', rowCount: 0 });
    }
  });
  it.each([NaN, 0, 9, 1.5])('rejects invalid concurrency before a request (%s)', async concurrency => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect((await runSiteAudit('https://fixture.invalid', { concurrency })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects an empty explicit table scope before a request', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect((await runSiteAudit('https://fixture.invalid', { onlyTables: [] })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it.each([['https://other.invalid/page'], ['/one', '/two', '/three', '/four', '/five'], ['javascript:alert(1)']])('rejects additional pages outside the bounded same-origin selection (%j)', async extraPages => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect((await runSiteAudit('https://site.invalid', { extraPages })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('retains page/code structure for websites without Supabase credentials', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(input);
      return new Response(url.pathname === '/' ? '<title>Home</title><a href="/search">Search</a><script src="/home.js"></script>' : url.pathname === '/search'
        ? '<title>Search</title><script src="/search.js"></script>' : url.pathname.endsWith('.js') ? `fetch('/api${url.pathname.replace('.js', '')}')` : '{}',
        { status: ['/', '/search', '/home.js', '/search.js'].includes(url.pathname) ? 200 : 404 });
    }));
    const result = await runSiteAudit('https://site.invalid', { extraPages: ['/search'] });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.backend).toBeNull();
      expect(result.value.report.structure?.pages.map(p => p.title)).toEqual(['Home', 'Search']);
      expect(result.value.report.structure?.pages[1]?.calls[0]).toMatchObject({ target: 'https://site.invalid/api/search', evidence: 'code' });
    }
  });
});
