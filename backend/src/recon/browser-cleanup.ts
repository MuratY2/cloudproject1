import { lstat, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { ChildProcess } from 'node:child_process';
import WebSocket from 'ws';
import { fetchDocument } from '../net/fetch.js';

/** Close the browser identified by this scan's private DevToolsActivePort file. */
export async function closeOwnedBrowser(endpoint: string, browserIdPath: string): Promise<boolean> {
  const version = await fetchDocument(`${endpoint}/json/version`, { timeoutMs: 1500 });
  if (!version.ok) return false;
  let socketUrl: URL;
  try {
    const value = JSON.parse(version.value.bodyText) as { webSocketDebuggerUrl?: unknown };
    if (typeof value.webSocketDebuggerUrl !== 'string') return false;
    socketUrl = new URL(value.webSocketDebuggerUrl);
    if (socketUrl.protocol !== 'ws:' || socketUrl.host !== new URL(endpoint).host ||
      socketUrl.pathname !== browserIdPath || socketUrl.username || socketUrl.password || socketUrl.search || socketUrl.hash) return false;
  } catch { return false; }
  const closed = await new Promise<boolean>(resolve => {
    const socket = new WebSocket(socketUrl, { handshakeTimeout: 1500, maxPayload: 64 * 1024 });
    let done = false;
    const finish = (ok: boolean) => { if (done) return; done = true; clearTimeout(timer); socket.terminate(); resolve(ok); };
    const timer = setTimeout(() => finish(false), 3000);
    socket.on('error', () => finish(false));
    socket.on('open', () => socket.send(JSON.stringify({ id: 1, method: 'Browser.close' })));
    socket.on('message', data => {
      try {
        const reply = JSON.parse(data.toString()) as { id?: number; error?: unknown };
        if (reply.id === 1 && reply.error) finish(false);
      } catch { finish(false); }
    });
    socket.on('close', () => finish(true));
  });
  if (!closed) return false;
  // A closed websocket alone does not prove that the browser listener stopped.
  for (let attempt = 0; attempt < 20; attempt++) {
    const alive = await fetchDocument(`${endpoint}/json/version`, { timeoutMs: 200 });
    if (!alive.ok) return true;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return false;
}

export async function stopChild(child: ChildProcess): Promise<boolean> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => { child.off('close', finish); resolve(false); }, 3000);
    child.once('close', finish);
    try { child.kill('SIGKILL'); } catch { clearTimeout(timer); child.off('close', finish); resolve(false); }
  });
}

/** Cleanup is diagnostic. It never replaces already-produced analysis. */
export async function cleanupBrowser(profileDir: string, launcher: ChildProcess | null): Promise<string[]> {
  const warnings: string[] = [];
  const target = resolve(profileDir);
  if (dirname(target) !== resolve(tmpdir()) || !/^baas-cdp-[A-Za-z0-9_-]+$/.test(basename(target))) {
    return ['Refused cleanup outside the dedicated scan profile directory.'];
  }
  try { if ((await lstat(target)).isSymbolicLink()) return ['Refused cleanup of a linked scan profile.']; }
  catch { return ['Scan profile could not be inspected for safe cleanup.']; }
  let closed = launcher === null;
  try {
    const [port, path] = (await readFile(join(profileDir, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/);
    if (port && /^\d+$/.test(port) && Number(port) > 0 && Number(port) <= 65535 && path?.startsWith('/devtools/browser/')) {
      closed = await closeOwnedBrowser(`http://127.0.0.1:${port}`, path);
    }
  } catch { /* Browser never exposed its own CDP identity. */ }
  // Never chase an exited/reused launcher PID or kill other Edge sessions.
  if (launcher && !(await stopChild(launcher))) warnings.push('The scan launcher did not confirm shutdown.');
  if (!closed && launcher?.pid) {
    warnings.push(`Dedicated browser shutdown was not confirmed. Its profile is retained at ${profileDir}.`);
    return warnings;
  }
  for (let attempt = 0; attempt < 10; attempt++) {
    try { await rm(target, { recursive: true, force: true }); return warnings; }
    catch { await new Promise(resolve => setTimeout(resolve, 150)); }
  }
  warnings.push(`Browser closed but its temporary profile could not be removed: ${profileDir}. Analysis results were retained.`);
  return warnings;
}
