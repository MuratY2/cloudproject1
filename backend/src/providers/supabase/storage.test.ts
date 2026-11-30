import { afterEach, describe, expect, it, vi } from 'vitest';
import { probeStorageBuckets } from './storage.js';
afterEach(() => vi.unstubAllGlobals());
describe('storage sensitivity', () => {
  it.each(['invoices', 'receipts', 'billing', 'private-documents'])('keeps names alone informational for %s', async bucket => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"name":"fixture.pdf"}]')));
    const result = await probeStorageBuckets('https://fixture.invalid', 'sb_publishable_fixture_public_key_123456', [bucket], false);
    expect(result[0]?.severity).toBe('info');
  });
  it('does not infer a vulnerability from listing alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[{"name":"fixture.bin"}]')));
    expect((await probeStorageBuckets('https://fixture.invalid', 'sb_publishable_fixture_public_key_123456', ['files'], false))[0]?.severity).toBe('info');
  });
});
