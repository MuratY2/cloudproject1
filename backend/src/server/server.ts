import { ScanBudget } from '../net/scan-budget.js';
import { ResourceSession } from './resources.js';
import { RequestBudget } from './budget.js';
import { inspectSample } from '../domain/exposure.js';
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { runSiteAudit, type SiteAuditOptions } from '../app/site-audit.js';
import type { SupabaseTarget } from '../domain/target.js';
import { RowReader, ROW_LIMITS } from './row-reader.js';
import { EntraAuthenticator, LocalTokenAuthenticator, type Authenticator, type AuthUser } from './auth.js';
import { MemoryScanStore, SCAN_ID, type ScanRecord, type ScanStore } from './store.js';

const MAX_BODY = 64 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
const POST_ROUTES = ['/api/audit', '/api/rows', '/api/repeat-reads', '/api/write-test', '/api/resource-action', '/api/progress', '/api/cancel', '/api/compare'];
const GA_CLIENT_ID = /^[0-9]{1,20}\.[0-9]{1,20}$/;

export interface AuditServerOptions {
  /** Validates the bearer token on every /api route. */
  readonly auth: Authenticator;
  /** Exact browser origins allowed to call the API (the static front end). */
  readonly allowedOrigins: readonly string[];
  /** Scan history and report persistence; scans still work without it. */
  readonly store?: ScanStore;
  /** Reject any Host header that is not loopback (local development). */
  readonly loopbackOnly?: boolean;
}

/**
 * The scan API. Scan state is held in memory by one instance (max instances = 1);
 * every action on a scan is tied to the user who started it.
 */
export function createAuditServer(options: AuditServerOptions) {
  const allowedOrigins = new Set(options.allowedOrigins.map(o => new URL(o).origin));
  let busy = false;
  let owner: string | null = null;
  let scanBudget:ScanBudget|null=null;
  let preview: { id: string; target: SupabaseTarget; tables: Set<string> } | null = null;
  const readBudget = new RequestBudget();
  const rowReader = new RowReader(readBudget);
  let resourceSession:ResourceSession|null=null;
  const server = createServer((req, res) => {
    void handle(req, res).catch(() => sendJson(res, 500, { ok: false, error: 'API request failed; no result can be confirmed.' }));
  });
  server.requestTimeout = 300_000;
  server.headersTimeout = 15_000;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive, nosnippet');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const route = (req.url ?? '/').split('?')[0]!;
    if (req.method === 'GET' && route === '/health') { sendJson(res, 200, { ok: true }); return; }
    if (options.loopbackOnly) {
      try {
        const local = new URL(`http://${req.headers.host ?? ''}`);
        if (!LOOPBACK_HOSTS.has(local.hostname) || local.username || local.password) throw new Error('Invalid host');
      } catch { sendJson(res, 403, { ok: false, error: 'Only loopback hosts are accepted in local mode.' }); return; }
    }
    const origin = req.headers.origin;
    if (origin !== undefined) {
      if (!allowedOrigins.has(origin)) { sendJson(res, 403, { ok: false, error: 'Cross-origin requests are not accepted from this origin.' }); return; }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (origin === undefined) { sendJson(res, 400, { ok: false, error: 'Preflight requires an Origin.' }); return; }
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '600' });
      res.end(); return;
    }
    if (req.method === 'GET' && route === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('User-agent: *\nDisallow: /\n'); return;
    }
    const reportMatch = /^\/api\/scans\/([^/]+)\/report$/.exec(route);
    const isGet = req.method === 'GET' && (route === '/api/me' || route === '/api/scans' || reportMatch !== null);
    if (!isGet && (req.method !== 'POST' || !POST_ROUTES.includes(route))) {
      sendJson(res, 404, { ok: false, error: 'not found' }); return;
    }
    const auth = await options.auth.authenticate(req.headers.authorization);
    if (!auth.ok) {
      if (auth.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
      sendJson(res, auth.status, { ok: false, error: auth.error }); return;
    }
    const user = auth.user;
    if (isGet) { await handleGet(res, route, reportMatch?.[1] ?? null, user); return; }
    if (route === '/api/write-test') {
      sendJson(res, 410, { ok: false, error: 'Write tests are disabled: an insert can trigger irreversible side effects and cleanup cannot be guaranteed.' }); return;
    }
    if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') {
      sendJson(res, 415, { ok: false, error: 'Send an application/json body.' }); return;
    }
    const raw = await readBody(req);
    if (raw === null) { sendJson(res, 413, { ok: false, error: 'Request body too large.' }); return; }
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid object');
      body = parsed as Record<string, unknown>;
    } catch { sendJson(res, 400, { ok: false, error: 'Send a JSON object.' }); return; }

    if (route !== '/api/audit' && owner !== null && owner !== user.id) {
      sendJson(res, 409, { ok: false, error: 'Current scan required.' }); return;
    }
    if (route === '/api/progress' || route === '/api/cancel') {
      if(busy && scanBudget){
        if(route==='/api/cancel')scanBudget.stop('Scan cancelled by the operator. Partial results retained.');
        sendJson(res,200,{ok:true,running:true,scan:scanBudget.snapshot(),budget:readBudget.snapshot()});return;
      }
      if (!resourceSession || body['scanId']!==resourceSession.id) {sendJson(res,409,{ok:false,error:'Current scan required.'});return;}
      if (route==='/api/cancel') resourceSession.cancel();
      sendJson(res,200,{ok:true,...resourceSession.snapshot()});return;
    }
    if (route === '/api/resource-action' || route === '/api/compare') {
      if (!resourceSession || body['scanId']!==resourceSession.id) {sendJson(res,409,{ok:false,error:'Current scan required.'});return;}
      if (busy || rowReader.busy) {sendJson(res,409,{ok:false,error:'A scan or read is already running.'});return;}
      const result=await (route==='/api/compare'?resourceSession.compare(body):resourceSession.action(body));sendJson(res,result.status,result.payload);return;
    }
    if (route === '/api/audit') {
      if (busy || rowReader.busy || resourceSession?.controller) { sendJson(res, 409, { ok: false, error: 'A scan or row read is already running.' }); return; }
      const strings = ['url', 'restUrl', 'anonKey', 'only', 'basis', 'pages', 'apiReads', 'gaClientId'];
      if (strings.some(k => body[k] !== undefined && typeof body[k] !== 'string') || typeof body['url'] !== 'string' || !body['url'].trim() ||
        ['deep', 'seedCommonTables'].some(k => body[k] !== undefined && typeof body[k] !== 'boolean') ||
        (body['concurrency'] !== undefined && typeof body['concurrency'] !== 'number') || body['reaCmd'] !== undefined ||
        (typeof body['gaClientId'] === 'string' && !GA_CLIENT_ID.test(body['gaClientId']))) {
        sendJson(res, 400, { ok: false, error: 'Invalid scan options. REA executable selection is configured locally, not through HTTP.' }); return;
      }
      const scanOptions: SiteAuditOptions = {
        ...(typeof body['restUrl'] === 'string' ? { restUrl: body['restUrl'] } : {}),
        ...(typeof body['anonKey'] === 'string' ? { anonKey: body['anonKey'] } : {}),
        ...(typeof body['only'] === 'string' ? { onlyTables: body['only'].split(',').map(s => s.trim()).filter(Boolean) } : {}),
        ...(typeof body['basis'] === 'string' ? { basis: body['basis'] } : {}),
        ...(typeof body['concurrency'] === 'number' ? { concurrency: body['concurrency'] } : {}),
        ...(typeof body['seedCommonTables'] === 'boolean' ? { seedCommonTables: body['seedCommonTables'] } : {}),
        deep: body['deep'] === true,
        ...(typeof body['apiReads']==='string'?{apiReads:body['apiReads'].split(/[\r\n]+/).map(s=>s.trim()).filter(Boolean)}:{}),
        ...(typeof body['pages'] === 'string' ? { extraPages: body['pages'].split(/[\s,]+/).map(s => s.trim()).filter(Boolean) } : {}),
      };
      busy = true;
      owner = user.id;
      scanBudget=new ScanBudget();
      preview = null;
      resourceSession=null;
      try {
        const result = await runSiteAudit(body['url'], {...scanOptions,networkBudget:scanBudget});
        if (!result.ok) { sendJson(res, 400, { ok: false, error: result.error.detail }); return; }
        const { report, backend, resources } = result.value;
        resourceSession=new ResourceSession(resources,readBudget);
        if (backend) preview = { id: randomBytes(16).toString('hex'), target: backend,
          tables: new Set(report.tableResults.filter(t => ['readable', 'no-visible-rows'].includes(t.status)).map(t => t.table)) };
        let saved: ScanRecord | null = null;
        if (options.store) {
          try { saved = await options.store.save(user, resourceSession.id, report, typeof body['gaClientId'] === 'string' ? { gaClientId: body['gaClientId'] } : {}); }
          catch (error) { process.stderr.write(`Saving scan ${resourceSession.id} failed: ${error instanceof Error ? error.message : String(error)}\n`); }
        }
        sendJson(res, 200, { ok: true, report, backend: preview ? { restUrl: preview.target.restUrl, scanId: preview.id } : null, rowLimits: ROW_LIMITS, scanId: resourceSession.id, saved: saved !== null, budget:readBudget.snapshot(), scanProgress:scanBudget.snapshot() });
      } finally { busy = false; }
      return;
    }

    if (busy || resourceSession?.controller) {sendJson(res,409,{ok:false,error:"A scan or resource action is running."});return;}
    const active = preview;
    if (!active || body['scanId'] !== active.id || typeof body['table'] !== 'string' || !active.tables.has(body['table'])) {
      sendJson(res, 409, { ok: false, error: 'Preview requires a readable table from the current scan. Run or refresh the scan.' }); return;
    }
    if (route === '/api/repeat-reads') {
      if (body['restUrl'] !== undefined || body['anonKey'] !== undefined || body['limit'] !== undefined || body['offset'] !== undefined ||
        typeof body['attempts'] !== 'number' || !Number.isSafeInteger(body['attempts']) || body['attempts'] < 2 || body['attempts'] > 100) {
        sendJson(res, 400, { ok: false, error: 'Use a table from the current scan and 2 to 100 attempts. Each request reads at most one row.' }); return;
      }
      const result = await rowReader.repeat(active.target, body['table'], body['attempts']);
      if (result.status === 429) res.setHeader('Retry-After', String(result.payload.retryAfterSeconds));
      sendJson(res, result.status, {...result.payload,budget:readBudget.snapshot()}); return;
    }
    const limit = body['limit'] === undefined ? 5 : body['limit'];
    const offset = body['offset'] === undefined ? 0 : body['offset'];
    if (body['restUrl'] !== undefined || body['anonKey'] !== undefined ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > ROW_LIMITS.maxRows ||
      typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER - limit) {
      sendJson(res, 400, { ok: false, error: `Use the scanned backend, a row count from 1 to ${ROW_LIMITS.maxRows}, and a non-negative integer offset.` }); return;
    }
    const result = await rowReader.read(active.target, body['table'], limit, offset);
    if (result.status === 429) res.setHeader('Retry-After', String(result.payload.retryAfterSeconds));
    sendJson(res, result.status, { ...result.payload, budget:readBudget.snapshot(), sampleFindings: 'rows' in result.payload ? inspectSample(result.payload.rows ?? [], active.target.restUrl + '/' + body['table']) : [] });
  }
  async function handleGet(res: ServerResponse, route: string, reportId: string | null, user: AuthUser): Promise<void> {
    if (route === '/api/me') { sendJson(res, 200, { ok: true, user: { name: user.name, username: user.username }, history: !!options.store }); return; }
    if (!options.store) { sendJson(res, 501, { ok: false, error: 'Scan history is not configured on this server.' }); return; }
    if (reportId === null) { sendJson(res, 200, { ok: true, scans: await options.store.list(user) }); return; }
    if (!SCAN_ID.test(reportId)) { sendJson(res, 400, { ok: false, error: 'Invalid scan ID.' }); return; }
    const link = await options.store.reportLink(user, reportId);
    if (!link) { sendJson(res, 404, { ok: false, error: 'Scan not found.' }); return; }
    sendJson(res, 200, { ok: true, ...link });
  }
  return server;
}

async function readBody(req: IncomingMessage): Promise<string | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let tooLarge = false;
  for await (const chunk of req) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > MAX_BODY) tooLarge = true;
    if (!tooLarge) chunks.push(Buffer.from(chunk));
  }
  return tooLarge ? null : Buffer.concat(chunks).toString('utf8');
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(payload));
}

function list(value: string | undefined): string[] {
  return (value ?? '').split(',').map(s => s.trim()).filter(Boolean);
}

async function cloudOptions(): Promise<AuditServerOptions> {
  const env = process.env;
  const { CloudScanStore } = await import('./cloud-store.js');
  const allowedOrigins = list(env['ALLOWED_ORIGINS']);
  if (!allowedOrigins.length || allowedOrigins.some(o => !o.startsWith('https://'))) throw new Error('Cloud mode requires ALLOWED_ORIGINS with HTTPS origins.');
  return {
    auth: new EntraAuthenticator({ tenantId: env['ENTRA_TENANT_ID'] ?? '', clientId: env['ENTRA_CLIENT_ID'] ?? '' }),
    allowedOrigins,
    store: new CloudScanStore({
      bucket: env['REPORTS_BUCKET'] ?? '', region: env['REPORTS_REGION'] ?? '',
      roleArn: env['AWS_ROLE_ARN'] ?? '', audience: env['AWS_FEDERATION_AUDIENCE'] ?? '',
    }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env['PORT'] ?? '4455');
  const hosted = process.env['BAAS_CLOUD'] === '1';
  const host = hosted ? '0.0.0.0' : '127.0.0.1';
  try {
    if (!Number.isInteger(port) || port < 1 || port > 65535 ||
      (process.env['HOST'] && !(hosted ? ['0.0.0.0'] : ['127.0.0.1', 'localhost']).includes(process.env['HOST']))) {
      throw new Error('The API requires a valid PORT and a HOST appropriate for its local or cloud mode.');
    }
    const localToken = randomBytes(32).toString('hex');
    const options: AuditServerOptions = hosted ? await cloudOptions() : {
      auth: new LocalTokenAuthenticator(localToken),
      allowedOrigins: list(process.env['ALLOWED_ORIGINS'] ?? 'http://127.0.0.1:5173'),
      store: new MemoryScanStore(),
      loopbackOnly: true,
    };
    const server = createAuditServer(options);
    server.on('error', error => { process.stderr.write(`API failed: ${error.message}\n`); process.exitCode = 1; });
    server.listen(port, host, () => process.stdout.write(`\nbaas-auditor API listening on ${host}:${port}\n` +
      (hosted ? '' : `Local bearer token: ${localToken}\n`) +
      'Automatic table checks are count-only. Row previews read data only when clicked. No target writes.\n'));
  } catch (error) { process.stderr.write(`${error instanceof Error ? error.message : 'Invalid API configuration.'}\n`); process.exitCode = 1; }
}
