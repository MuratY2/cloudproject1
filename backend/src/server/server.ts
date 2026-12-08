import { randomBytes, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { EntraAuthenticator, LocalTokenAuthenticator, type Authenticator } from './auth.js';
import { CloudPlannerStore } from './cloud-store.js';
import { MemoryPlannerStore, type AnalyticsSession, type PlannerStore } from './store.js';

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_JSON = 8_192;

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const buffers: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    const buffer = Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > MAX_JSON) throw new RequestError(413, 'Request is too large.');
    buffers.push(buffer);
  }
  try {
    const data: unknown = JSON.parse(Buffer.concat(buffers).toString());
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Record<string, unknown>;
  } catch {
    // Return the same error for invalid JSON and non-object JSON.
  }
  throw new RequestError(400, 'Expected a JSON object.');
}

function send(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function dueDate(value: unknown): string {
  if (value === '' || value === undefined) return '';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value > '0000-12-31') {
    const parsed = new Date(value);
    if (Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value) return value;
  }
  throw new RequestError(400, 'Enter a valid due date.');
}

function analyticsSession(body: Record<string, unknown>): AnalyticsSession | undefined {
  const { clientId, sessionId } = body;
  if (typeof clientId === 'string' && /^\d{1,20}\.\d{1,20}$/.test(clientId)
      && typeof sessionId === 'string' && /^\d{1,15}$/.test(sessionId)) {
    return { clientId, sessionId };
  }
  return undefined;
}

interface PlannerServerConfig {
  auth: Authenticator;
  allowedOrigins: string[];
  store: PlannerStore;
}

export function createPlannerServer({ auth, allowedOrigins, store }: PlannerServerConfig) {
  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin;
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Vary', 'Origin');
    if (origin && allowedOrigins.includes(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      response.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
    }
    const path = request.url?.split('?')[0] ?? '';
    if (request.method === 'GET' && path === '/health') return send(response, 200, { ok: true });
    if (!path.startsWith('/api/')) return send(response, 404, { error: 'Not found.' });
    if (origin && !allowedOrigins.includes(origin)) return send(response, 403, { error: 'Origin is not allowed.' });
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }

    const result = await auth.authenticate(request.headers.authorization);
    if (!result.ok) {
      if (result.status === 401) response.setHeader('WWW-Authenticate', 'Bearer');
      return send(response, result.status, { error: result.error });
    }
    const user = result.user.id;

    if (path === '/api/tasks') {
      if (request.method === 'GET') return send(response, 200, { tasks: await store.list(user) });
      if (request.method === 'POST') {
        const body = await readJson(request);
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
        if (!title || title.length > 120 || subject.length > 60) {
          throw new RequestError(400, 'Enter a task up to 120 characters and a subject up to 60 characters.');
        }
        const task = { id: randomUUID(), title, subject, dueDate: dueDate(body.dueDate), completed: false, createdAt: new Date().toISOString() };
        await store.add(user, task);
        return send(response, 201, { task });
      }
    }

    if (path.startsWith('/api/tasks/') && request.method === 'PATCH') {
      const id = path.slice('/api/tasks/'.length);
      if (!UUID.test(id)) return send(response, 404, { error: 'Task not found.' });
      const body = await readJson(request);
      if (typeof body.completed !== 'boolean') throw new RequestError(400, 'Choose a completion status.');
      if (!await store.complete(user, id, body.completed)) return send(response, 404, { error: 'Task not found.' });
      return send(response, 200, { completed: body.completed });
    }

    if (path === '/api/exports' && request.method === 'POST') {
      const body = await readJson(request);
      const tasks = await store.list(user);
      if (!tasks.length) return send(response, 400, { error: 'Add a task before exporting your plan.' });
      const id = randomUUID();
      await store.export(user, id, { createdAt: new Date().toISOString(), tasks }, analyticsSession(body));
      return send(response, 202, { id });
    }

    if (path.startsWith('/api/exports/') && request.method === 'GET') {
      const id = path.slice('/api/exports/'.length);
      const report = UUID.test(id) ? await store.report(user, id) : null;
      if (report) return send(response, 200, report);
      return send(response, 404, { error: 'Export not found.' });
    }
    return send(response, 404, { error: 'Not found.' });
  }

  return createServer((request, response) => {
    void handle(request, response).catch(error => {
      if (response.destroyed) return;
      if (error instanceof RequestError) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        return send(response, error.status, { error: error.message });
      }
      console.error('Planner request failed', error instanceof Error ? error.name : 'Error');
      return send(response, 500, { error: 'The planner could not finish this request. Try again.' });
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cloud = process.env['PLANNER_CLOUD'] === '1';
  const token = cloud ? '' : randomBytes(32).toString('hex');
  const allowedOrigins = (process.env['ALLOWED_ORIGINS'] ?? 'http://localhost:5173,http://127.0.0.1:5173').split(',');
  const config = cloud ? {
    auth: new EntraAuthenticator({ tenantId: process.env['ENTRA_TENANT_ID'] ?? '', clientId: process.env['ENTRA_CLIENT_ID'] ?? '' }),
    store: new CloudPlannerStore({
      bucket: process.env['REPORTS_BUCKET'] ?? '',
      region: process.env['REPORTS_REGION'] ?? '',
      roleArn: process.env['AWS_ROLE_ARN'] ?? '',
      audience: process.env['AWS_FEDERATION_AUDIENCE'] ?? '',
    }),
  } : { auth: new LocalTokenAuthenticator(token), store: new MemoryPlannerStore() };
  const port = Number(process.env['PORT'] ?? 4455);
  const host = cloud ? '0.0.0.0' : '127.0.0.1';
  createPlannerServer({ ...config, allowedOrigins }).listen(port, host, () => {
    console.log(`Study Planner API listening on ${host}:${port}`);
    if (!cloud) console.log(`Local token: ${token}`);
  });
}
