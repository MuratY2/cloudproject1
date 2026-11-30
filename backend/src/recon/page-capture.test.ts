import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { describe, expect, it } from 'vitest';
import { captureOwnedPage } from './page-capture.js';
import { listen, close } from '../../tests/fixture-server.js';

describe('dedicated page capture boundary', () => {
  it('captures methods, status, and initiators on reload while discarding header/body/query values', async () => {
    let origin = '';
    const server = createServer((_req, res) => res.end(JSON.stringify([{ id: 'owned', type: 'page', url: 'https://site.invalid/one',
      webSocketDebuggerUrl: origin.replace('http:', 'ws:') + '/devtools/page/owned' }])));
    const wss = new WebSocketServer({ server });
    origin = await listen(server);
    const commands: string[] = [];
    wss.on('connection', socket => socket.on('message', data => {
      const { id, method } = JSON.parse(data.toString()); commands.push(method);
      let result = {};
      if (method === 'Page.getFrameTree') result = { frameTree: { frame: { url: 'https://site.invalid/one' } } };
      if (method === 'DOM.getDocument') result = { root: { nodeName: 'HTML', children: [
        { nodeName: 'TITLE', children: [{ nodeValue: 'Owned page' }] }, { nodeName: 'A', attributes: ['href', '/two?q=private-value'] },
        { nodeName: 'FORM', attributes: ['action', '/api/submit', 'method', 'post'] },
      ] } };
      socket.send(JSON.stringify({ id, result }));
      if (method === 'Page.reload') {
        socket.send(JSON.stringify({ method: 'Network.requestWillBeSent', params: { requestId: 'r1', type: 'Fetch', documentURL: 'https://site.invalid/one?session=private-value',
          request: { url: 'https://site.invalid/api/items?token=private-value', method: 'POST', headers: { Authorization: 'private-header' }, postData: 'private-body' },
          initiator: { type: 'script', stack: { callFrames: [{ url: 'https://site.invalid/page.js', lineNumber: 3 }] } } } }));
        socket.send(JSON.stringify({ method: 'Network.responseReceived', params: { requestId: 'r1', type: 'Fetch', response: { status: 201 } } }));
        socket.send(JSON.stringify({ method: 'Network.requestWillBeSent', params: { requestId: 'r2', type: 'Fetch', documentURL: 'https://site.invalid/one',
          request: { url: 'https://site.invalid/two?_rsc=private-value', method: 'GET', headers: { RSC: '1', 'Next-Router-Prefetch': '1' } }, initiator: { type: 'script' } } }));
        socket.send(JSON.stringify({ method: 'Network.responseReceived', params: { requestId: 'r2', type: 'Fetch', response: { status: 200 } } }));
      }
    }));
    try {
      const result = await captureOwnedPage(origin, 'owned', 'https://site.invalid/one', 30);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.calls[0]).toMatchObject({ target: 'https://site.invalid/api/items', method: 'POST', status: 201, evidence: 'network', source: 'https://site.invalid/page.js', line: 4, queryParameters: ['token'], pageUrl: 'https://site.invalid/one', purpose: 'api' });
        expect(result.value.calls[1]).toMatchObject({ target: 'https://site.invalid/two', purpose: 'page-data', prefetch: true, status: 200, queryParameters: ['_rsc'] });
        expect(result.value.links).toEqual(['https://site.invalid/two']);
        expect(JSON.stringify(result.value)).not.toMatch(/private-(value|header|body)/);
      }
      expect(commands.indexOf('Network.enable')).toBeLessThan(commands.indexOf('Page.reload'));
      expect(commands).not.toContain('Runtime.evaluate');
    } finally { for (const client of wss.clients) client.terminate(); await new Promise<void>(resolve => wss.close(() => resolve())); await close(server); }
  });
  it('rejects a foreign page identity before connecting or reloading', async () => {
    const server = createServer((_req, res) => res.end('[{"id":"owned","type":"page","url":"https://other.invalid","webSocketDebuggerUrl":"ws://127.0.0.1:1/devtools/page/owned"}]'));
    const origin = await listen(server);
    try { expect((await captureOwnedPage(origin, 'owned', 'https://site.invalid')).ok).toBe(false); }
    finally { await close(server); }
  });
});
