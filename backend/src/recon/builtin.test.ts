import { afterEach, describe, expect, it, vi } from 'vitest';
import { reconViaFetch } from './builtin.js';
afterEach(() => vi.unstubAllGlobals());
describe('crawler discovery coverage', () => {
  const root = '<script src="/app.js"></script> https://fixture.supabase.co sb_publishable_fixture_public_key_123456';
  it('records a guessed chunk 404 as a coverage note without failing the completed scan', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url.endsWith('/') ? root : url.endsWith('/app.js')
      ? 'const chunk="/_next/static/missing.js"; db.from("profiles")' : '{}', { status: url.includes('missing') ? 404 : 200 })));
    const result = await reconViaFetch('https://site.invalid');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.incomplete).toBe(false);
      expect(result.value.coverageNotes.join(' ')).toContain('HTTP 404');
      expect(result.value.tables).toEqual(['profiles']);
    }
  });
  it('keeps a missing explicitly linked script as a failed requested check', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url.endsWith('/') ? root : '{}', { status: url.endsWith('/') ? 200 : 404 })));
    const result = await reconViaFetch('https://site.invalid');
    expect(result.ok && result.value.incomplete).toBe(true);
  });
  it('does not fetch an additional page redirect outside the selected origin', async () => {
    const fetch = vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://other.invalid/page' } }));
    vi.stubGlobal('fetch', fetch);
    const result = await reconViaFetch('https://site.invalid/page', { pageOrigin: 'https://site.invalid' });
    expect(result.ok).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
