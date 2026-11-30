import WebSocket from 'ws';
import type { PageStructure, SiteCall } from '../domain/structure.js';
import { type AuditError, type Result, err, ok } from '../domain/result.js';
import { fetchDocument } from '../net/fetch.js';
import { dedupeCalls, describeUrl } from './structure.js';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | null => value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

/** Product capture of this scan's dedicated page. Never attaches to the user's browser. */
export async function captureOwnedPage(endpoint: string, targetId: string, expectedUrl: string, observationMs = 3500): Promise<Result<PageStructure, AuditError>> {
  let socket: WebSocket | undefined;
  const pending = new Map<number, { resolve: (value: RecordValue) => void; reject: (error: Error) => void }>();
  const expectedOrigin = new URL(expectedUrl).origin;
  try {
    const discovery = await fetchDocument(endpoint + '/json', { timeoutMs: 2000 });
    if (!discovery.ok) return discovery;
    const targets: unknown = JSON.parse(discovery.value.bodyText);
    const target = list(targets).map(record).find(t => t?.['id'] === targetId && t['type'] === 'page');
    if (!target || typeof target['url'] !== 'string' || new URL(target['url']).origin !== expectedOrigin || typeof target['webSocketDebuggerUrl'] !== 'string') throw new Error('The dedicated page identity could not be verified.');
    const wsUrl = new URL(target['webSocketDebuggerUrl']);
    const httpEndpoint = new URL(endpoint);
    if (httpEndpoint.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(httpEndpoint.hostname) || wsUrl.protocol !== 'ws:' || wsUrl.host !== httpEndpoint.host ||
      wsUrl.pathname !== `/devtools/page/${targetId}` || wsUrl.username || wsUrl.password || wsUrl.search || wsUrl.hash) throw new Error('The page debugger endpoint did not match this scan.');
    socket = new WebSocket(wsUrl, { handshakeTimeout: 3000, maxPayload: 8 * 1024 * 1024 });
    const requests: { id: string; type: string; call: SiteCall }[] = [];
    const active = new Map<string, number>();
    const scripts = new Set<string>();
    const limitations: string[] = [];
    let nextId = 0;
    const fail = (error: Error) => { for (const p of pending.values()) p.reject(error); pending.clear(); };
    socket.on('error', error => fail(error));
    socket.on('close', () => fail(new Error('Dedicated page capture disconnected.')));
    socket.on('message', data => {
      let message: RecordValue | null;
      try { message = record(JSON.parse(data.toString())); } catch { fail(new Error('Invalid browser capture message.')); return; }
      if (!message) return;
      if (typeof message['id'] === 'number') {
        const p = pending.get(message['id']);
        if (!p) return;
        pending.delete(message['id']);
        if (message['error']) p.reject(new Error('A browser capture command failed.'));
        else p.resolve(record(message['result']) ?? {});
        return;
      }
      const params = record(message['params']);
      if (!params || typeof params['requestId'] !== 'string') return;
      const requestId = params['requestId'];
      if (message['method'] === 'Network.requestWillBeSent') {
        const request = record(params['request']);
        const url = typeof request?.['url'] === 'string' ? describeUrl(request['url']) : null;
        if (!url || typeof request?.['method'] !== 'string') return;
        if (params['type'] === 'Script') scripts.add(url.url);
        if (requests.length >= 750) { if (!limitations.length) limitations.push('Network capture reached 750 request records; later requests were omitted.'); return; }
        const previous = requests[active.get(requestId) ?? -1];
        const redirect = record(params['redirectResponse']);
        if (previous && typeof redirect?.['status'] === 'number') previous.call = { ...previous.call, status: redirect['status'] };
        const initiator = record(params['initiator']);
        let stack = record(initiator?.['stack']);
        let frame: RecordValue | null = null;
        for (let depth = 0; stack && depth < 6; depth++, stack = record(stack['parent'])) {
          frame = list(stack['callFrames']).map(record).find(f => typeof f?.['url'] === 'string' && f['url']) ?? null;
          if (frame) break;
        }
        const source = typeof frame?.['url'] === 'string' ? describeUrl(frame['url'])?.url : typeof initiator?.['url'] === 'string' ? describeUrl(initiator['url'])?.url : null;
        const headerFlags = Object.fromEntries(Object.entries(record(request['headers']) ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
        const pageData = url.queryParameters.includes('_rsc') || headerFlags['rsc'] === '1';
        const parsedUrl = new URL(url.url);
        const purpose = pageData ? 'page-data' : parsedUrl.pathname === '/cdn-cgi/rum' || parsedUrl.hostname === 'cloudflareinsights.com' ? 'telemetry' :
          parsedUrl.pathname.startsWith('/api/') || /\.supabase\.(co|in)$/i.test(parsedUrl.hostname) ? 'api' : 'request';
        const documentUrl = typeof params['documentURL'] === 'string' ? describeUrl(params['documentURL'])?.url : null;
        active.set(requestId, requests.length);
        requests.push({ id: requestId, type: typeof params['type'] === 'string' ? params['type'] : 'Other', call: {
          kind: 'http', target: url.url, method: request['method'], status: null, evidence: 'network', producer: 'browser', source: source ?? null,
          line: typeof frame?.['lineNumber'] === 'number' && Number.isInteger(frame['lineNumber']) ? frame['lineNumber'] + 1 : null,
          queryParameters: url.queryParameters, mechanism: 'Browser request observed during a fresh page load' } });
        const added = requests.at(-1)!;
        added.call = { ...added.call, purpose, ...(pageData && headerFlags['next-router-prefetch'] === '1' ? { prefetch: true } : {}),
          ...(documentUrl ? { pageUrl: documentUrl } : {}) };
      }
      if (message['method'] === 'Network.responseReceived') {
        const item = requests[active.get(requestId) ?? -1];
        const response = record(params['response']);
        if (item && typeof response?.['status'] === 'number') item.call = { ...item.call, status: response['status'] };
        if (item && typeof params['type'] === 'string') item.type = params['type'];
      }
      if (message['method'] === 'Network.loadingFailed') {
        const item = requests[active.get(requestId) ?? -1];
        if (item) item.call = { ...item.call, mechanism: 'Browser request observed; loading failed' };
      }
    });
    await new Promise<void>((resolve, reject) => { socket!.once('open', resolve); socket!.once('error', reject); });
    const command = (method: string, params: RecordValue = {}): Promise<RecordValue> => new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Browser capture command timed out.')); }, 8000);
      pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
      socket!.send(JSON.stringify({ id, method, params }));
    });
    const originOfFrame = async () => {
      const tree = await command('Page.getFrameTree');
      const frame = record(record(tree['frameTree'])?.['frame']);
      if (typeof frame?.['url'] !== 'string' || new URL(frame['url']).origin !== expectedOrigin) throw new Error('The dedicated page navigated outside its selected origin; mixed results were discarded.');
      return frame['url'];
    };
    await originOfFrame();
    await command('Network.enable');
    await command('Page.enable');
    // One reload after arming capture includes initial Fetch/XHR calls, not only later timers.
    await command('Page.reload');
    await new Promise(resolve => setTimeout(resolve, observationMs));
    const finalUrl = await originOfFrame();
    const dom = await command('DOM.getDocument', { depth: -1, pierce: false });
    const root = record(dom['root']);
    if (!root) throw new Error('No DOM structure was returned for the selected page.');
    const links = new Set<string>();
    const forms: { action: string; method: string }[] = [];
    let title: string | null = null;
    let nodes = 0;
    const visit = (node: RecordValue) => {
      if (++nodes > 15000) return;
      const attrs: Record<string, string> = {};
      const values = list(node['attributes']);
      for (let i = 0; i + 1 < values.length; i += 2) if (typeof values[i] === 'string' && typeof values[i + 1] === 'string') attrs[String(values[i]).toLowerCase()] = String(values[i + 1]);
      const name = String(node['nodeName'] ?? '').toLowerCase();
      if (name === 'title') title = list(node['children']).map(record).map(n => String(n?.['nodeValue'] ?? '')).join('').slice(0, 160);
      if (name === 'script' && attrs['src']) { const url = describeUrl(attrs['src'], finalUrl); if (url) scripts.add(url.url); }
      if (name === 'a' && attrs['href']) { const url = describeUrl(attrs['href'], finalUrl); if (url && new URL(url.url).origin === expectedOrigin) links.add(url.url); }
      if (name === 'form') { const url = describeUrl(attrs['action'] ?? finalUrl, finalUrl); if (url) forms.push({ action: url.url, method: (attrs['method'] ?? 'GET').toUpperCase() }); }
    };
    const stack = [root];
    while (stack.length && nodes < 15000) {
      const node = stack.pop()!; visit(node);
      for (const child of list(node['children']).reverse()) { const n = record(child); if (n) stack.push(n); }
    }
    if (stack.length) limitations.push('DOM inventory reached 15,000 nodes; later links/forms were omitted.');
    if (scripts.size > 150 || links.size > 100 || forms.length > 30) limitations.push('Page inventory was capped at 150 scripts, 100 links, and 30 forms.');
    await originOfFrame();
    return ok({ url: describeUrl(finalUrl)!.url, title, status: requests.filter(r => r.type === 'Document' && r.call.target === describeUrl(finalUrl)!.url).at(-1)?.call.status ?? null,
      capture: 'browser', scripts: [...scripts].slice(0, 150), links: [...links].slice(0, 100), forms: forms.slice(0, 30),
      calls: dedupeCalls(requests.filter(r => ['Fetch', 'XHR', 'EventSource', 'WebSocket'].includes(r.type)).map(r => r.call)),
      limitations: [...limitations, `Observed a fresh anonymous page load for ${observationMs} ms. Later requests, login, and interactions are outside this capture.`] });
  } catch (cause) {
    return err({ kind: 'recon-failed', detail: cause instanceof Error ? cause.message : 'Page structure capture failed.' });
  } finally {
    for (const p of pending.values()) p.reject(new Error('Page capture ended.'));
    pending.clear(); socket?.terminate();
  }
}
