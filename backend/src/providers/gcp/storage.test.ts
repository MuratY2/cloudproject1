import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deriveGcsBuckets, probeGcsBuckets } from './storage.js';

let server: Server;
let origin: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture.invalid');
    const match = url.pathname.match(/^\/storage\/v1\/b\/([^/]+)\/o$/);
    res.setHeader('content-type', 'application/json');
    if (!match) { res.statusCode = 400; res.end('{}'); return; }
    const bucket = decodeURIComponent(match[1]!);
    if (bucket === 'public-listable') { res.statusCode = 200; res.end(JSON.stringify({ kind: 'storage#objects', items: [{ name: 'exports/users.csv' }, { name: 'backup.sql' }] })); return; }
    if (bucket === 'public-empty') { res.statusCode = 200; res.end(JSON.stringify({ kind: 'storage#objects' })); return; }
    if (bucket === 'private-bucket') { res.statusCode = 403; res.end(JSON.stringify({ error: { code: 403, message: 'Access denied.' } })); return; }
    res.statusCode = 404; res.end(JSON.stringify({ error: { code: 404, message: 'The specified bucket does not exist.' } }));
  });
  origin = await new Promise<string>(resolve => server.listen(0, '127.0.0.1', () => resolve('http://127.0.0.1:' + (server.address() as { port: number }).port)));
});
afterAll(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));

describe('deriveGcsBuckets', () => {
  it('derives default and explicit buckets from a Firebase config', () => {
    const buckets = deriveGcsBuckets([{ text: 'const firebaseConfig={projectId:"my-app-123",storageBucket:"my-app-123.appspot.com",apiKey:"AIzaxxxx"};' }]);
    expect(buckets).toContain('my-app-123.appspot.com');
    expect(buckets).toContain('my-app-123.firebasestorage.app');
  });
  it('derives buckets from referenced storage URLs and ignores junk', () => {
    const buckets = deriveGcsBuckets([{ text: 'fetch("https://storage.googleapis.com/assets-bucket/logo.png");https://firebasestorage.googleapis.com/v0/b/media-bucket/o/x' }]);
    expect(buckets).toContain('assets-bucket');
    expect(buckets).toContain('media-bucket');
    expect(deriveGcsBuckets([{ text: 'no buckets here' }])).toEqual([]);
  });
});

describe('probeGcsBuckets', () => {
  it('flags anonymously listable buckets and records existing-but-denied ones', async () => {
    const result = await probeGcsBuckets(['public-listable', 'public-empty', 'private-bucket', 'missing-bucket'], { storageOrigin: origin });
    expect(result.checked).toBe(4);
    const high = result.findings.find(f => f.severity === 'high');
    expect(high?.title).toBe('Public Cloud Storage bucket: public-listable');
    expect(high?.evidence).toContain('backup.sql');
    expect(high?.category).toBe('gcp-storage');
    expect(high?.disposition).toBe('needs-verification');
    const medium = result.findings.find(f => f.severity === 'medium');
    expect(medium?.title).toContain('allows anonymous listing: public-empty');
    // A missing bucket produces no finding; a denied-but-existing bucket is a coverage note, not a finding.
    expect(result.findings.map(f => f.title).some(t => t.includes('missing-bucket'))).toBe(false);
    expect(result.notes.join(' ')).toContain('private-bucket');
  });
  it('produces nothing for buckets that do not exist', async () => {
    const result = await probeGcsBuckets(['missing-bucket'], { storageOrigin: origin });
    expect(result.findings).toEqual([]);
    expect(result.notes).toEqual([]);
  });
});
