import { afterEach, describe, expect, it, vi } from 'vitest';

const controls = vi.hoisted(() => ({ cleanup: vi.fn(async () => ['Profile remains locked; analysis retained.']) }));
vi.mock('./browser-cleanup.js', () => ({ cleanupBrowser: controls.cleanup, stopChild: vi.fn(async () => true) }));
vi.mock('node:fs', async importOriginal => ({ ...(await importOriginal<typeof import('node:fs')>()),
  existsSync: () => true, mkdtempSync: () => 'C:/fixture/baas-cdp-owned', readFileSync: () => '12345\n/devtools/browser/owned',
}));
vi.mock('node:child_process', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  return { spawn: (command: string) => {
    const child = Object.assign(new EventEmitter(), { pid: 12345, exitCode: 0, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(), kill: () => true });
    if (command === 'rea-fixture') queueMicrotask(() => {
      child.stdout.end(JSON.stringify({ capture: { scripts_observed: 1, scripts_analyzed: 1 },
        observations: { endpoints: [], routes: [], source_maps: { items: [] }, chunks: { nodes: [{ url: 'https://site.invalid/app.js' }] } }, inferences: [], limitations: [] }));
      child.emit('close', 0);
    });
    return child;
  } };
});
import { reaDeepScan } from './rea-cdp.js';
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
describe('Windows handoff and cleanup failures', () => {
  it('retains discovered resources when the launcher exits and profile cleanup warns', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url.endsWith('/json')
      ? '[{"type":"page","id":"target-fixture","url":"https://site.invalid"}]'
      : "const url='https://fixture.supabase.co'; const key='sb_publishable_fixture_public_key_123456'; db.from('profiles'); db.rpc('update_my_profile'); db.rpc('username_available');")));
    const pending = reaDeepScan('https://site.invalid', { browserPath: 'browser-fixture', reaCmd: ['rea-fixture'] });
    await vi.advanceTimersByTimeAsync(2500);
    const result = await pending;
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.tables).toEqual(['profiles']);
      expect(result.value.keys).toEqual([{ kind: 'publishable', value: 'sb_publishable_fixture_public_key_123456' }]);
      expect(result.value.rpcs).toEqual(['update_my_profile', 'username_available']);
      expect(result.value.cleanupWarnings).toContain('Profile remains locked; analysis retained.');
    }
  });
});
