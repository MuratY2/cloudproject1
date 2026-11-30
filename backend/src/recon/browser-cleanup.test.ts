import { createServer } from 'node:http';
import { mkdtemp, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { WebSocketServer } from 'ws';
import { describe, expect, it } from 'vitest';
import { cleanupBrowser, closeOwnedBrowser } from './browser-cleanup.js';
import { listen } from '../../tests/fixture-server.js';

describe('owned browser cleanup', () => {
  it('closes the CDP browser after its launcher already exited, then removes its profile', async () => {
    const profile = await mkdtemp(join(tmpdir(), 'baas-cdp-test-'));
    const identity = '/devtools/browser/owned-fixture';
    let origin = '';
    const server = createServer((_req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: origin.replace('http:', 'ws:') + identity })));
    const ws = new WebSocketServer({ server });
    let command = '';
    ws.on('connection', socket => socket.on('message', data => {
      command = JSON.parse(data.toString()).method;
      socket.close(); server.close();
    }));
    origin = await listen(server);
    await writeFile(join(profile, 'DevToolsActivePort'), new URL(origin).port + '\n' + identity);
    try {
      const launcher = { pid: 12345, exitCode: 0, signalCode: null } as ChildProcess;
      expect(await cleanupBrowser(profile, launcher)).toEqual([]);
      expect(command).toBe('Browser.close');
      await expect(access(profile)).rejects.toThrow();
    } finally { ws.close(); server.closeAllConnections(); server.close(); }
  });
  it('does not send a shutdown command to a different browser identity', async () => {
    let origin = '';
    const server = createServer((_req, res) => res.end(JSON.stringify({ webSocketDebuggerUrl: origin.replace('http:', 'ws:') + '/devtools/browser/someone-else' })));
    origin = await listen(server);
    try { expect(await closeOwnedBrowser(origin, '/devtools/browser/owned')).toBe(false); }
    finally { server.closeAllConnections(); server.close(); }
  });
  it('refuses recursive cleanup outside the dedicated temporary profile scope', async () => {
    expect((await cleanupBrowser(process.cwd(), null))[0]).toContain('Refused cleanup');
  });
});
