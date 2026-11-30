import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok } from '../domain/result.js';
import { supabaseGet } from '../providers/supabase/http.js';
import { RowReader } from './row-reader.js';

vi.mock('../providers/supabase/http.js', () => ({ supabaseGet: vi.fn() }));
const get = vi.mocked(supabaseGet);
const target = { kind: 'supabase', source: 'cli-flag', restUrl: 'https://fixture.invalid', anonKey: 'sb_publishable_synthetic_fixture' } as const;
const response = (rows: unknown[], range: string | null, status = 200) => ok({ status, bodyText: JSON.stringify(rows), headers: new Headers(range ? { 'content-range': range } : {}) });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); get.mockReset(); });

describe('explicit bounded database row reads', () => {
  it('follows actual returned page sizes, preserves offsets, and stops at the visible result end', async () => {
    get.mockImplementation(async url => {
      const query = new URL(url).searchParams;
      const offset = Number(query.get('offset'));
      const length = Math.min(2, 5 - offset);
      return response(Array.from({ length }, (_, i) => ({ id: offset + i })), `${offset}-${offset + length - 1}/5`);
    });
    const result = await new RowReader().read(target, 'profiles', 10, 0);
    expect(result.status).toBe(200);
    expect(result.payload).toMatchObject({ rows: [{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
      stats: { requested: 10, returned: 5, nextOffset: 5, exhausted: true, paginationVerified: true, upstreamRequests: 3 } });
    expect(get.mock.calls.map(([url]) => new URL(url).searchParams.get('offset'))).toEqual(['0', '2', '4']);
    expect(get.mock.calls.every(([, options]) => options.maxBytes! <= 5_000_000 && options.timeoutMs! <= 15_000)).toBe(true);
  });
  it('rejects an ignored row cap and stops pagination when Content-Range repeats the wrong offset', async () => {
    get.mockResolvedValueOnce(response([{ id: 1 }, { id: 2 }], '0-1/10'));
    const reader = new RowReader();
    expect((await reader.read(target, 'profiles', 1, 0)).status).toBe(502);
    get.mockResolvedValueOnce(response([{ id: 1 }], '0-0/10'));
    const shifted = await reader.read(target, 'profiles', 1, 5);
    expect(shifted.status).toBe(502);
    expect(shifted.payload).toMatchObject({ error: expect.stringContaining('unexpected range') });
  });
  it('retains already fetched rows when a later page hits an upstream rate limit', async () => {
    get.mockResolvedValueOnce(response([{ id: 1 }], '0-0/10')).mockResolvedValueOnce(response([], null, 429));
    const result = await new RowReader().read(target, 'profiles', 5, 0);
    expect(result.payload).toMatchObject({ ok: true, rows: [{ id: 1 }], stats: { returned: 1, stoppedReason: expect.stringContaining('429'), exhausted: false, upstreamRequests: 2 } });
  });
  it('bounds repeats across different scans/tables and releases the budget after a minute', async () => {
    let now = 1000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    get.mockResolvedValue(response([], null));
    const reader = new RowReader();
    for (let i = 0; i < 20; i++) expect((await reader.read(target, `table-${i}`, 1, 0)).status).toBe(200);
    expect((await reader.read(target, 'profiles', 1, 0))).toMatchObject({ status: 429, payload: { retryAfterSeconds: 60 } });
    expect(get).toHaveBeenCalledTimes(20);
    now += 60_000;
    expect((await reader.read(target, 'profiles', 1, 0)).status).toBe(200);
  });
  it('serializes concurrent reads and releases the lock on completion', async () => {
    let complete!: (value: Awaited<ReturnType<typeof supabaseGet>>) => void;
    get.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
    const reader = new RowReader();
    const pending = reader.read(target, 'profiles', 5, 0);
    expect((await reader.read(target, 'profiles', 5, 0)).status).toBe(409);
    complete(response([], null));
    await pending;
    expect(reader.busy).toBe(false);
  });
  it('marks unverifiable ranges explicitly and respects the time deadline', async () => {
    let now = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    get.mockImplementation(async () => { now += 30_001; return response([{ id: 1 }], null); });
    const result = await new RowReader().read(target, 'profiles', 20, 0);
    expect(result.payload).toMatchObject({ ok: true, stats: { paginationVerified: false, stoppedReason: expect.stringContaining('deadline'), upstreamRequests: 1 } });
  });
});

describe('small repeated-read diagnostics', () => {
  it('spaces sequential one-row reads and returns measurements without row contents', async () => {
    vi.useFakeTimers();
    get.mockResolvedValue(response([{ email: 'fixture@example.invalid' }], '0-0/7'));
    const reader = new RowReader();
    const pending = reader.repeat(target, 'profiles', 5);
    await vi.advanceTimersByTimeAsync(0);
    expect(get).toHaveBeenCalledTimes(1);
    expect((await reader.read(target, 'profiles', 1, 0)).status).toBe(409);
    expect((await reader.repeat(target, 'profiles', 2)).status).toBe(409);
    await vi.advanceTimersByTimeAsync(1999);
    expect(get).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(result.payload).toMatchObject({ ok: true, outcome: 'no-block-observed', requested: 5, completed: 5, succeeded: 5, durationMs: 2000 });
    expect(JSON.stringify(result)).not.toContain('fixture@example.invalid');
    expect(get.mock.calls.every(([url, options]) => url.endsWith('?select=*&limit=1&offset=0') && options.maxBytes === 64000)).toBe(true);
    expect(reader.busy).toBe(false);
  });
  it('stops at the first target 429 and preserves Retry-After evidence without retrying', async () => {
    vi.useFakeTimers();
    get.mockResolvedValueOnce(response([{ id: 1 }], '0-0/7')).mockResolvedValueOnce(ok({ status: 429, bodyText: '{}', headers: new Headers({ 'retry-after': '60' }) }));
    const pending = new RowReader().repeat(target, 'profiles', 10);
    await vi.runAllTimersAsync();
    const result = await pending;
    expect(result).toMatchObject({ status: 200, payload: { outcome: 'rate-limited', completed: 2, succeeded: 1 } });
    expect(result.payload.calls?.[1]).toMatchObject({ status: 429, retryAfter: '60' });
    expect(get).toHaveBeenCalledTimes(2);
  });
  it.each([401,403,500])('does not mistake upstream HTTP %i for confirmed rate limiting', async status => {
    get.mockResolvedValue(response([], null, status));
    const result = await new RowReader().repeat(target, 'profiles', 5);
    expect(result.payload).toMatchObject({ outcome: status === 500 ? 'inconclusive' : 'access-denied', completed: 1, succeeded: 0 });
    expect(get).toHaveBeenCalledTimes(1);
  });
  it('runs repeat checks on a budget independent of row fetches', async () => {
    get.mockResolvedValue(response([], null));
    const reader = new RowReader();
    for (let i = 0; i < 20; i++) await reader.read(target, 'profiles', 1, 0); // exhaust the 20/min row-fetch budget
    expect((await reader.read(target, 'profiles', 1, 0)).status).toBe(429);
    vi.useFakeTimers();
    const pending = reader.repeat(target, 'profiles', 2); // still runs: it draws from its own budget
    await vi.runAllTimersAsync();
    expect((await pending).status).toBe(200);
    vi.useRealTimers();
    expect(get).toHaveBeenCalledTimes(22);
  });
  it('does not spend the row-fetch budget on repeat checks', async () => {
    vi.useFakeTimers();
    get.mockResolvedValue(response([], null));
    const reader = new RowReader();
    const pending = reader.repeat(target, 'profiles', 10);
    await vi.runAllTimersAsync(); await pending;
    vi.useRealTimers();
    for (let i = 0; i < 20; i++) expect((await reader.read(target, 'profiles', 1, 0)).status).toBe(200);
    expect((await reader.read(target, 'profiles', 1, 0)).status).toBe(429);
    expect(get).toHaveBeenCalledTimes(30);
  });
  it('discards an oversized row array and releases its lock', async () => {
    get.mockResolvedValue(response([{ id: 1 }, { id: 2 }], '0-1/7'));
    const reader = new RowReader();
    expect((await reader.repeat(target, 'profiles', 5)).payload).toMatchObject({ outcome: 'inconclusive', completed: 1, succeeded: 0 });
    expect(reader.busy).toBe(false);
  });
  it('enforces the deadline and never reports a partial check as all-successful', async () => {
    vi.useFakeTimers();
    get.mockImplementation(async () => { vi.setSystemTime(Date.now() + 90000); return response([], null); });
    const pending = new RowReader().repeat(target, 'profiles', 5);
    await vi.runAllTimersAsync();
    expect((await pending).payload).toMatchObject({ outcome: 'inconclusive', completed: 1 });
  });
  it.each([1,101,2.5,NaN])('rejects invalid attempt count %s without a request', async attempts => {
    expect((await new RowReader().repeat(target, 'profiles', attempts)).status).toBe(400);
    expect(get).not.toHaveBeenCalled();
  });
});
