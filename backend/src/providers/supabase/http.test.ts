import { afterEach, describe, expect, it, vi } from 'vitest';
import { supabaseGet, supabaseRequest } from './http.js';
import { fetchDocument } from '../../net/fetch.js';

const key = 'sb_publishable_fixture_public_key_123456';
afterEach(() => vi.unstubAllGlobals());
describe('read-only HTTP boundary', () => {
  it('uses opaque publishable keys only in apikey, stripping any supplied bearer credentials', async () => {
    const fetch = vi.fn(async () => new Response('[]')); vi.stubGlobal('fetch', fetch);
    await supabaseGet('https://fixture.invalid/rest/v1/profiles', { anonKey: key, headers: { Authorization: 'Bearer privileged-fixture' } });
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('apikey')).toBe(key);
    expect(headers.get('authorization')).toBeNull();
  });
  it('uses a legacy anon JWT as both apikey and bearer without persisting it in output', async () => {
    const jwt = [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'), Buffer.from('{"role":"anon"}').toString('base64url'), 'fixture_signature'].join('.');
    const fetch = vi.fn(async () => new Response('[]')); vi.stubGlobal('fetch', fetch);
    await supabaseGet('https://fixture.invalid/rest/v1/profiles', { anonKey: jwt });
    const headers = new Headers(fetch.mock.calls[0]?.[1]?.headers);
    expect(headers.get('apikey')).toBe(jwt);
    expect(headers.get('authorization')).toBe(`Bearer ${jwt}`);
  });
  it('rejects unknown credentials before reaching the network', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    expect((await supabaseGet('https://fixture.invalid/rest/v1/profiles', { anonKey: 'unknown' })).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('rejects table inserts and untyped deletes before sending a request', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    for (const method of ['POST', 'DELETE']) {
      const result = await supabaseRequest('https://fixture.invalid/rest/v1/profiles', { anonKey: key, method: method as 'POST' });
      expect(result.ok).toBe(false);
    }
    expect(fetch).not.toHaveBeenCalled();
  });
  it('does not follow redirects carrying target credentials', async () => {
    const fetch = vi.fn(async () => new Response('', { status: 302, headers: { location: 'https://other.invalid' } }));
    vi.stubGlobal('fetch', fetch);
    expect((await supabaseGet('https://fixture.invalid/rest/v1/profiles', { anonKey: key })).ok).toBe(false);
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: 'manual' });
  });
  it('fails rather than treating an oversized response as complete', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('abcdef')));
    expect((await fetchDocument('https://fixture.invalid', { maxBytes: 3 })).ok).toBe(false);
  });
  it('keeps its deadline active while consuming a stalled response body', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => new Response(new ReadableStream({
      start(controller) { init.signal.addEventListener('abort', () => controller.error(new Error('aborted'))); },
    }))));
    const result = await fetchDocument('https://fixture.invalid', { timeoutMs: 20 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.detail).toContain('timed out');
  });
});
