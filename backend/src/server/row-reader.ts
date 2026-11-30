import { RequestBudget } from './budget.js';
import type { SupabaseTarget } from '../domain/target.js';
import { supabaseGet } from '../providers/supabase/http.js';

export const ROW_LIMITS = { maxRows: 10_000, pageSize: 1000, maxBytes: 5_000_000, deadlineMs: 30_000, requestsPerMinute: 20 } as const;
export const REPEAT_LIMITS = { maxAttempts: 100, intervalMs: 500, deadlineMs: 90_000, maxBytes: 512_000, responseBytes: 64_000 } as const;

/** One read at a time and a process-wide upstream budget, independent of scan IDs. */
export class RowReader {
  busy = false;
  // Row fetches (data pulls) keep the conservative 20/min budget; the repeated-read
  // diagnostic gets its own, larger budget so the operator can choose how many to send.
  constructor(readonly budget = new RequestBudget(), readonly repeatBudget = new RequestBudget(REPEAT_LIMITS.maxAttempts + 20, 60_000)) {}

  /** A bounded rate-limit probe, not a load test. Never retries a block or retains row contents. */
  async repeat(target: SupabaseTarget, table: string, attempts: number) {
    if (this.busy) return { status: 409, payload: { ok: false, error: 'A row read or repeated-read check is already running.' } };
    if (!Number.isSafeInteger(attempts) || attempts < 2 || attempts > REPEAT_LIMITS.maxAttempts) {
      return { status: 400, payload: { ok: false, error: `Choose 2 to ${REPEAT_LIMITS.maxAttempts} read requests.` } };
    }
    const started = Date.now();

    if (this.repeatBudget.snapshot().remaining < attempts) return { status: 429, payload: {
      ok: false, error: 'The dashboard does not have enough repeated-read requests left this minute. This is not a target-side block.',
      retryAfterSeconds: this.repeatBudget.snapshot().retryAfterSeconds,
    } };
    this.busy = true;
    try {
      const calls: { path: string; status: number | null; durationMs: number; bytes: number; rows: number; retryAfter: string | null }[] = [];
      let bytes = 0;
      let succeeded = 0;
      let outcome = 'no-block-observed';
      let summary = 'All requested reads succeeded. No block was observed in this small check; this does not prove that rate limits are absent.';
      for (let i = 0; i < attempts; i++) {
        if (i) await new Promise(resolve => setTimeout(resolve, REPEAT_LIMITS.intervalMs));
        const now = Date.now();
        if (now - started >= REPEAT_LIMITS.deadlineMs || bytes >= REPEAT_LIMITS.maxBytes) {
          outcome = 'inconclusive'; summary = 'The check stopped at its time or response-size limit.'; break;
        }
        const path = `/rest/v1/${encodeURIComponent(table)}?select=*&limit=1&offset=0`;
        if (!this.repeatBudget.take()) break;
        const response = await supabaseGet(target.restUrl + path, { anonKey: target.anonKey,
          timeoutMs: Math.min(5000, REPEAT_LIMITS.deadlineMs - (now - started)),
          maxBytes: Math.min(REPEAT_LIMITS.responseBytes, REPEAT_LIMITS.maxBytes - bytes), headers: { 'cache-control': 'no-cache' } });
        const call = { path, status: response.ok ? response.value.status : null, durationMs: Date.now() - now,
          bytes: response.ok ? Buffer.byteLength(response.value.bodyText) : 0, rows: 0,
          retryAfter: response.ok ? response.value.headers.get('retry-after')?.slice(0, 64) ?? null : null };
        calls.push(call); bytes += call.bytes;
        if (!response.ok) { outcome = 'inconclusive'; summary = 'No usable response: ' + response.error.detail; break; }
        if (call.status === 429) { outcome = 'rate-limited'; summary = 'The target returned HTTP 429. Rate limiting was observed; no further requests were sent.'; break; }
        if (call.status === 401 || call.status === 403) {
          outcome = 'access-denied'; summary = `The target returned HTTP ${call.status}. Access was denied; the response alone does not establish the cause. No further requests were sent.`; break;
        }
        if (response.value.status < 200 || response.value.status >= 300) {
          outcome = 'inconclusive'; summary = `The target returned HTTP ${response.value.status}; the check stopped.`; break;
        }
        let page: unknown;
        try { page = JSON.parse(response.value.bodyText); } catch { page = null; }
        if (!Array.isArray(page) || page.length > 1 || page.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
          outcome = 'inconclusive'; summary = 'The target did not return the requested row array or ignored the one-row limit; the check stopped.'; break;
        }
        call.rows = page.length;
        succeeded++;
      }
      return { status: 200, payload: { ok: true, outcome, summary, requested: attempts, completed: calls.length,
        succeeded,
        bytes, durationMs: Date.now() - started, intervalMs: REPEAT_LIMITS.intervalMs, calls } };
    } finally { this.busy = false; }
  }

  async read(target: SupabaseTarget, table: string, limit: number, offset: number) {
    if (this.busy) return { status: 409, payload: { ok: false, error: 'A row read is already running.' } };
    const started = Date.now();

    if (!this.budget.snapshot().remaining) return {
      status: 429, payload: { ok: false, error: 'Dashboard row-read budget reached. Wait before reading again.',
        retryAfterSeconds: this.budget.snapshot().retryAfterSeconds },
    };
    this.busy = true;
    try {
      const rows: Record<string, unknown>[] = [];
      const calls: { path: string; status: number | null; durationMs: number; bytes: number; rows: number }[] = [];
      let bytes = 0;
      let exhausted = false;
      let stoppedReason: string | null = null;
      let paginationVerified = true;
      while (rows.length < limit) {
        const now = Date.now();

        if (!this.budget.snapshot().remaining) { stoppedReason = 'Dashboard upstream budget reached (20 row requests per minute).'; break; }
        if (now - started >= ROW_LIMITS.deadlineMs) { stoppedReason = 'Row read reached the 30-second deadline.'; break; }
        const pageLimit = Math.min(ROW_LIMITS.pageSize, limit - rows.length);
        const pageOffset = offset + rows.length;
        const path = `/rest/v1/${encodeURIComponent(table)}?select=*&limit=${pageLimit}&offset=${pageOffset}`;
        if (!this.budget.take()) break;
        const response = await supabaseGet(target.restUrl + path, { anonKey: target.anonKey,
          timeoutMs: Math.min(15_000, ROW_LIMITS.deadlineMs - (now - started)), maxBytes: ROW_LIMITS.maxBytes - bytes });
        const call = { path, status: response.ok ? response.value.status : null, durationMs: Date.now() - now,
          bytes: response.ok ? Buffer.byteLength(response.value.bodyText) : 0, rows: 0 };
        calls.push(call);
        bytes += call.bytes;
        if (!response.ok || response.value.status < 200 || response.value.status >= 300) {
          stoppedReason = response.ok ? `Upstream HTTP ${response.value.status}; access or rate limits may have changed.` : response.error.detail;
          break;
        }
        let page: unknown;
        try { page = JSON.parse(response.value.bodyText); } catch { page = null; }
        if (!Array.isArray(page) || page.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
          stoppedReason = 'The database did not return a row array.'; break;
        }
        if (page.length > pageLimit) { stoppedReason = 'The database ignored the requested row limit; this response was discarded.'; break; }
        const range = response.value.headers.get('content-range');
        const parsed = range?.match(/^(\d+)-(\d+)\/(\d+|\*)$/);
        if (page.length && parsed && (Number(parsed[1]) !== pageOffset || Number(parsed[2]) - Number(parsed[1]) + 1 !== page.length)) {
          stoppedReason = 'The database returned an unexpected range; pagination stopped to avoid repeated pages.'; break;
        }
        paginationVerified &&= !!parsed || page.length === 0;
        call.rows = page.length;
        rows.push(...page as Record<string, unknown>[]);
        const total = parsed && parsed[3] !== '*' ? Number(parsed[3]) : null;
        if (!page.length || (total !== null && offset + rows.length >= total)) { exhausted = true; break; }
        if (bytes >= ROW_LIMITS.maxBytes) { stoppedReason = 'Row read reached the 5 MB response budget.'; break; }
        // A backend may impose a smaller page cap. Continue from the actual row count.
      }
      const stats = { requested: limit, returned: rows.length, offset, nextOffset: offset + rows.length, exhausted,
        stoppedReason, paginationVerified, bytes, durationMs: Date.now() - started, upstreamRequests: calls.length, calls };
      if (!rows.length && stoppedReason) return { status: 502, payload: { ok: false, error: stoppedReason, stats } };
      return { status: 200, payload: { ok: true, rows, columns: [...new Set(rows.flatMap(Object.keys))], stats } };
    } finally { this.busy = false; }
  }
}
