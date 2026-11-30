import { createServer, type Server } from 'node:http';
import { spawn } from 'node:child_process';

export const PUBLIC_KEY = 'sb_publishable_fixture_public_key_123456';
export async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No fixture port');
  return `http://127.0.0.1:${address.port}`;
}
export async function close(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

/** A target we own; no internet requests or real data are needed. */
export async function startFixture() {
  const requests: { path: string; method: string; authorization?: string }[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture.invalid');
    requests.push({ path: req.url ?? '/', method: req.method ?? 'GET', ...(req.headers.authorization ? { authorization: req.headers.authorization } : {}) });
    res.setHeader('content-type', 'application/json');
    const json = (body: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(body)); };
    if (url.pathname === '/') {
      res.setHeader('content-type', 'text/html');
      res.setHeader('content-security-policy', "default-src 'self'");
      res.setHeader('x-frame-options', 'DENY');
      res.end('<html><script src="/app.js"></script></html>'); return;
    }
    if (url.pathname === '/app.js') { res.setHeader('content-type', 'application/javascript'); res.end('window.fixture = true;'); return; }
    if (url.pathname === '/rest/v1/') {
      json({ swagger: '2.0', definitions: {
        profiles: { properties: { id: { type: 'integer' }, email: { type: 'string' } } },
        empty: { properties: {} }, blocked: { properties: {} }, uncertain: { properties: {} },
      }, paths: { '/profiles': { get: {} }, '/empty': { get: {} }, '/blocked': { get: {} }, '/uncertain': { get: {} }, '/rpc/export_records': { post: {} } } }); return;
    }
    if (url.pathname === '/rest/v1/profiles') {
      if (Number(url.searchParams.get('limit')) > 0) {
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const rows = Array.from({ length: Math.min(Number(url.searchParams.get('limit')), Math.max(0, 7 - offset)) }, (_, index) => ({ id: offset + index + 1, email: 'fixture@example.invalid' }));
        res.setHeader('content-range', rows.length ? `${offset}-${offset + rows.length - 1}/7` : '*/7');
        json(rows); return;
      }
      res.setHeader('content-range', '*/7'); json([]); return;
    }
    if (url.pathname === '/rest/v1/empty') { res.setHeader('content-range', '*/0'); json([]); return; }
    if (url.pathname === '/rest/v1/blocked') { json({ code: '42501', message: 'permission denied' }, 403); return; }
    if (url.pathname === '/rest/v1/uncertain') { json({ error: 'fixture upstream unavailable' }, 503); return; }
    if (url.pathname === '/storage/v1/object/list/private-documents') { json([{ name: 'fixture-document.pdf', id: 'fixture-id' }]); return; }
    json({ error: 'not found' }, 404);
  });
  return { server, origin: await listen(server), requests };
}

export async function runNode(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', text => { stdout += text; });
    child.stderr.on('data', text => { stderr += text; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('CLI fixture timed out')); }, 15_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}
