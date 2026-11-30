import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseFirebaseConfig, firestoreCollectionCandidates, probeFirestore, rtdbCandidates, probeRtdb, type FirebaseConfig } from './firebase.js';

const listen = (s: Server) => new Promise<string>(r => s.listen(0, '127.0.0.1', () => r('http://127.0.0.1:' + (s.address() as { port: number }).port)));
let api: Server, locked: Server, apiOrigin: string, lockedOrigin: string;

beforeAll(async () => {
  api = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    res.setHeader('content-type', 'application/json');
    // Realtime Database shallow root read (open).
    if (url.pathname === '/.json') { res.statusCode = 200; res.end(JSON.stringify({ visits: true, config: true })); return; }
    const m = url.pathname.match(/\/databases\/\(default\)\/documents\/([^/]+)$/);
    if (!m) { res.statusCode = 404; res.end('{}'); return; }
    const coll = decodeURIComponent(m[1]!);
    if (coll === 'ziyaretler') { res.statusCode = 200; res.end(JSON.stringify({ documents: [{ name: 'x/ziyaretler/1', fields: { tarih: { stringValue: '2026-01-01' }, site: { stringValue: 'a' } } }] })); return; }
    if (coll === 'empty-open') { res.statusCode = 200; res.end('{}'); return; }
    if (coll === 'locked') { res.statusCode = 403; res.end(JSON.stringify({ error: { code: 403 } })); return; }
    res.statusCode = 404; res.end(JSON.stringify({ error: { code: 404 } }));
  });
  locked = createServer((_req, res) => { res.statusCode = 401; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ error: 'Permission denied' })); });
  apiOrigin = await listen(api);
  lockedOrigin = await listen(locked);
});
afterAll(() => Promise.all([api, locked].map(s => new Promise<void>(r => { s.closeAllConnections(); s.close(() => r()); }))));

describe('parseFirebaseConfig', () => {
  it('reads an init.json config and treats an empty databaseURL as absent', () => {
    const cfg = parseFirebaseConfig('{"apiKey":"REDACTED_FIREBASE_WEB_KEY","databaseURL":"","projectId":"testprojectweb-101","storageBucket":"testprojectweb-101.firebasestorage.app"}');
    expect(cfg.projectId).toBe('testprojectweb-101');
    expect(cfg.apiKey).toBe('REDACTED_FIREBASE_WEB_KEY');
    expect(cfg.storageBucket).toBe('testprojectweb-101.firebasestorage.app');
    expect(cfg.databaseURL).toBeNull();
  });
});

describe('firestoreCollectionCandidates', () => {
  it('harvests bare string-literal names and collection() calls, dropping stopwords', () => {
    const c = firestoreCollectionCandidates([{ text: "const a=['dersler','ziyaretciler','ziyaretler'];collection(db,'users');'true';'button'" }], false);
    expect(c).toContain('ziyaretler');
    expect(c).toContain('dersler');
    expect(c).toContain('users');
    expect(c).not.toContain('true');
    expect(c).not.toContain('button');
  });
});

describe('rtdbCandidates', () => {
  it('uses databaseURL and derives the default instance from projectId', () => {
    const withUrl = rtdbCandidates({ projectId: 'p', apiKey: null, databaseURL: 'https://myapp-default-rtdb.firebaseio.com', storageBucket: null } as FirebaseConfig);
    expect(withUrl).toContain('https://myapp-default-rtdb.firebaseio.com');
    const derived = rtdbCandidates({ projectId: 'coolproj', apiKey: null, databaseURL: null, storageBucket: null });
    expect(derived).toContain('https://coolproj-default-rtdb.firebaseio.com');
  });
});

describe('probeFirestore', () => {
  it('flags publicly readable collections with field names, notes denied ones, ignores missing', async () => {
    const r = await probeFirestore('testprojectweb-101', 'AIzaKEY', ['ziyaretler', 'empty-open', 'locked', 'absent'], { firestoreOrigin: apiOrigin });
    const high = r.findings.find(f => f.severity === 'high');
    expect(high?.title).toBe('Public Firestore collection: ziyaretler');
    expect(high?.evidence).toContain('tarih');
    expect(high?.evidence).not.toContain('2026-01-01'); // field names only, never values
    expect(r.findings.some(f => f.title.includes('empty-open'))).toBe(true);
    expect(r.findings.some(f => f.title.includes('absent'))).toBe(false);
    expect(r.notes.join(' ')).toContain('locked');
  });
});

describe('probeRtdb', () => {
  it('flags an open root and notes a locked database', async () => {
    const r = await probeRtdb([apiOrigin, lockedOrigin]);
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]!.severity).toBe('critical');
    expect(r.findings[0]!.evidence).toContain('visits');
    expect(r.notes.join(' ')).toContain('denied anonymous root reads');
  });
});
