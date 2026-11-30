import { type AuditError, type Result, networkError, err, ok } from '../domain/result.js';
import { publicDispatcher } from './scope.js';
import { fetch as guardedFetch } from 'undici';
import { currentScanBudget } from './scan-budget.js';

/** Hosted redirect hops to follow before giving up; each hop is revalidated as public. */
const MAX_REDIRECTS = 5;
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

export interface FetchedDocument {
  readonly status: number;
  readonly headers: Headers;
  readonly bodyText: string;
  readonly url: string;
}

/** The deadline covers headers AND body consumption. Partial JSON is never silently accepted. */
export async function fetchDocument(url: string, options: {
  timeoutMs?: number; maxBytes?: number; init?: RequestInit; signal?: AbortSignal;
} = {}): Promise<Result<FetchedDocument, AuditError>> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 3_000_000;
  const scan=currentScanBudget();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Hosted mode forces redirect:'manual' so each hop can be revalidated as public; we then
  // follow them here (re-running publicDispatcher per hop) unless the caller asked for manual
  // handling itself (reconViaFetch enforces same-origin page redirects that way).
  const wantManual = options.init?.redirect === 'manual';
  let dispatcher: Awaited<ReturnType<typeof publicDispatcher>> | undefined;
  let currentUrl = url;
  try {
    for (let hop = 0; ; hop++) {
      if(scan && !scan.take())return err(networkError(scan.stoppedReason ?? 'Scan cancelled; partial results retained.'));
      if (process.env['BAAS_CLOUD'] === '1') dispatcher = await publicDispatcher(currentUrl);
      const signals=[controller.signal,...(options.signal?[options.signal]:[]),...(scan?[scan.controller.signal]:[])];
      const requestInit = { ...options.init,
        ...(dispatcher ? { dispatcher, redirect: 'manual' as const } : {}),
        signal: AbortSignal.any(signals) };
      // Use the matching installed client with its dispatcher, rather than Node's bundled version.
      const client=dispatcher ? guardedFetch as unknown as typeof fetch : fetch;
      const response = await client(currentUrl, requestInit as unknown as RequestInit);
      if (dispatcher && !wantManual && REDIRECT_CODES.has(response.status) && hop < MAX_REDIRECTS) {
        const location = response.headers.get('location');
        if (location) {
          await response.body?.cancel().catch(() => {});
          await dispatcher.close(); dispatcher = undefined;
          currentUrl = new URL(location, currentUrl).href;
          continue;
        }
      }
      const reader = response.body?.getReader();
      let bodyText = '';
      if (reader) {
        const decoder = new TextDecoder();
        let bytes = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if(scan && !scan.consume(value.byteLength)){await reader.cancel();return err(networkError(scan.stoppedReason!));}
          if (bytes > maxBytes) {
            await reader.cancel();
            return err(networkError(`Response exceeded ${maxBytes} bytes; check is incomplete.`, response.status));
          }
          bodyText += decoder.decode(value, { stream: true });
        }
        bodyText += decoder.decode();
      }
      return ok({ status: response.status, headers: response.headers, bodyText, url: response.url || currentUrl });
    }
  } catch (cause) {
    return err(networkError(scan?.controller.signal.aborted ? scan.stoppedReason ?? 'Scan cancelled.' : controller.signal.aborted ? `Request timed out after ${timeoutMs}ms.` :
      cause instanceof Error ? cause.message : String(cause)));
  } finally { clearTimeout(timer); await dispatcher?.close(); }
}
