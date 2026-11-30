import { type AuditError, err, ok, networkError, type Result } from '../domain/result.js';
import { extractBuckets, extractRpcs, extractSupabaseCreds, extractTables } from './extract.js';
import { fetchDocument } from '../net/fetch.js';
import type { SupabaseKey } from '../domain/target.js';
import type { ScriptStructure, SiteStructure } from '../domain/structure.js';
import { assembleStructure, extractScriptStructure, pageFromHtml } from './structure.js';

/**
 * Built-in recon. Fetches the target site and the JavaScript bundles it links,
 * then scans that text for the Supabase project URL and the anon/publishable
 * key. These values are shipped to every visitor's browser by design — this
 * just automates reading them, so the operator never has to paste keys by hand.
 *
 * It only reads text and regex-scans it; it never executes any fetched script.
 * Bounded: capped number of bundles, per-response size cap, and a timeout.
 */

export interface ReconResult {
  readonly structure: SiteStructure;
  readonly keys: readonly SupabaseKey[];
  readonly restUrl: string;
  readonly anonKey: string;
  /** Table names observed in the bundle's supabase.from('…') / REST calls — not guesses. */
  readonly tables: readonly string[];
  /** Storage bucket names seen in supabase.storage.from('…') calls. */
  readonly buckets: readonly string[];
  /** RPC function names seen in supabase.rpc('…') calls. */
  readonly rpcs: readonly string[];
  /** Other backend keys seen while scanning (e.g. a leaked service_role key). */
  readonly warnings: readonly string[];
  readonly coverageNotes: readonly string[];
  readonly incomplete: boolean;
}

export interface BuiltinReconOptions {
  readonly onDocument?: (text: string, url: string) => void;
  /** Keep selected HTML pages within this origin, including redirects. Script assets may be third-party. */
  readonly pageOrigin?: string;
  readonly maxScripts?: number;
  readonly perResponseBytes?: number;
  readonly timeoutMs?: number;
  /** Hard cap on total files fetched while crawling the JS chunk graph. */
  readonly maxFiles?: number;
  /** Max breadth-first rounds of chunk discovery. */
  readonly maxRounds?: number;
}

const DEFAULTS = { maxScripts: 20, perResponseBytes: 6_000_000, timeoutMs: 20_000, maxFiles: 120, maxRounds: 4 } as const;

export async function reconViaFetch(siteUrl: string, options: BuiltinReconOptions = {}): Promise<Result<ReconResult, AuditError>> {
  const cfg = { ...DEFAULTS, ...options };
  const normalized = normalizeUrl(siteUrl);
  if (!normalized) return err({ kind: 'recon-failed', detail: `not a valid http(s) URL: ${siteUrl}` });

  const rootFetch = await fetchText(normalized, cfg.perResponseBytes, cfg.timeoutMs, cfg.pageOrigin);
  if (!rootFetch.ok) return err({ kind: 'recon-failed', detail: `could not fetch ${normalized}: ${rootFetch.error.detail}` });

  options.onDocument?.(rootFetch.value.body, rootFetch.value.finalUrl);
  const baseUrl = rootFetch.value.finalUrl;
  const origin = new URL(baseUrl).origin;
  const texts: string[] = [rootFetch.value.body];
  const page = pageFromHtml(rootFetch.value.body, baseUrl, rootFetch.value.status);
  const scripts: ScriptStructure[] = [];

  // Breadth-first crawl of the JS chunk graph. SPAs/Next.js lazy-load most of
  // their code, so the .from('…') calls we need live in chunks that are only
  // *referenced* by the initially-linked scripts. We follow those references
  // (same-origin .js only) up to a bounded number of files/rounds.
  const seen = new Set<string>([normalized, baseUrl]);
  let frontier: ScriptCandidate[] = dedupeUrls(extractScriptUrls(rootFetch.value.body, baseUrl)).map(url => ({ url, required: true }));
  for (const script of frontier) seen.add(script.url);
  let filesFetched = 1;
  const coverageWarnings: string[] = [];
  const coverageNotes: string[] = [];

  for (let round = 0; round < cfg.maxRounds && frontier.length > 0 && filesFetched < cfg.maxFiles; round++) {
    const batch = frontier.slice(0, cfg.maxFiles - filesFetched);
    const results = await fetchManyDetailed(batch, cfg.perResponseBytes, cfg.timeoutMs, coverageWarnings, coverageNotes);
    if (batch.length < frontier.length) coverageNotes.push('Script discovery reached its file cap; additional candidate addresses were not visited.');
    filesFetched += batch.length;

    const next: ScriptCandidate[] = [];
    for (const r of results) {
      options.onDocument?.(r.body, r.finalUrl);
      texts.push(r.body);
      scripts.push(extractScriptStructure(r.body, r.finalUrl, baseUrl));
      for (const ref of extractJsUrls(r.body, r.finalUrl, origin)) {
        if (!seen.has(ref)) {
          seen.add(ref);
          next.push({ url: ref, required: false });
        }
      }
    }
    frontier = next;
  }
  if (frontier.length) coverageNotes.push('Script discovery reached its round/file limit; additional chunks may exist.');

  const haystack = texts.join('\n');
  const found = extractSupabaseCreds(haystack);
  const structure = assembleStructure([page], scripts, [], [], coverageNotes);
  if (!found.restUrl || !found.anonKey) {
    const miss = !found.restUrl && !found.anonKey ? 'Supabase URL or anon key' : !found.restUrl ? 'Supabase URL' : 'anon key';
    return err({
      kind: 'recon-failed',
      detail: `crawled ${filesFetched} file(s) but found no ${miss}. Paste the URL + anon key manually, or point recon at a page that uses the backend.`,
      warnings: [...found.warnings, ...coverageWarnings, ...coverageNotes],
      keys: found.keys, restUrl: found.restUrl,
      structure,
    });
  }
  const tables = extractTables(haystack, found.restUrl);
  const buckets = extractBuckets(haystack);
  const rpcs = extractRpcs(haystack);
  return ok({ restUrl: found.restUrl, anonKey: found.anonKey, keys: found.keys, structure, tables, buckets, rpcs,
    warnings: [...found.warnings, ...coverageWarnings], coverageNotes, incomplete: coverageWarnings.length > 0 });
}

/**
 * Extract further JavaScript URLs referenced inside a chunk: webpack/Next.js
 * chunk paths that appear as string literals, build manifests, etc. Same-origin
 * only, .js only — we are reading code to scan it, never executing it.
 */
function extractJsUrls(js: string, baseUrl: string, origin: string): string[] {
  const urls = new Set<string>();
  const patterns = [
    /["'\`]((?:\.?\.?\/)?_next\/static\/[^"'\`]+?\.js)["'\`]/g,
    /["'\`]((?:\.?\.?\/)?static\/chunks\/[^"'\`]+?\.js)["'\`]/g,
    /["'\`]((?:https?:)?\/\/[^"'\`]+?\.js)["'\`]/g,
  ];
  for (const re of patterns) {
    for (const m of js.matchAll(re)) {
      const resolved = resolveUrl(m[1] ?? '', baseUrl);
      if (resolved && new URL(resolved).origin === origin && /\.js(\?|$)/.test(resolved)) urls.add(resolved);
    }
  }
  return [...urls];
}

function dedupeUrls(urls: readonly string[]): string[] {
  return [...new Set(urls)];
}

function extractScriptUrls(html: string, baseUrl: string): string[] {
  const urls = new Set<string>();
  const patterns = [
    /<script[^>]+src=["']([^"']+)["']/gi,
    /<link[^>]+rel=["']modulepreload["'][^>]*href=["']([^"']+)["']/gi,
    /<link[^>]+href=["']([^"']+\.js)["'][^>]*rel=["']modulepreload["']/gi,
  ];
  for (const re of patterns) {
    for (const m of html.matchAll(re)) {
      const raw = m[1];
      if (!raw) continue;
      const resolved = resolveUrl(raw, baseUrl);
      if (resolved && /^https?:/.test(resolved)) urls.add(resolved);
    }
  }
  return [...urls];
}

interface FetchedText {
  readonly status: number;
  readonly body: string;
  readonly finalUrl: string;
}

interface ScriptCandidate { readonly url: string; readonly required: boolean }

async function fetchManyDetailed(urls: readonly ScriptCandidate[], maxBytes: number, timeoutMs: number, warnings: string[], coverageNotes: string[]): Promise<FetchedText[]> {
  const out: FetchedText[] = [];
  const concurrency = 8;
  const queue = [...urls];
  const workers = Array.from({ length: concurrency }, async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) break;
      const r = await fetchText(next.url, maxBytes, timeoutMs);
      if (r.ok) out.push(r.value);
      else if (!next.required && r.error.kind === 'network' && r.error.status === 404) {
        coverageNotes.push(`Candidate script not present: ${new URL(next.url).pathname} (HTTP 404).`);
      } else warnings.push(`Script discovery incomplete: ${new URL(next.url).pathname}: ${r.error.detail}`);
    }
  });
  await Promise.all(workers);
  return out;
}

async function fetchText(url: string, maxBytes: number, timeoutMs: number, pageOrigin?: string): Promise<Result<FetchedText, AuditError>> {
  let selectedUrl = url;
  for (let redirect = 0; redirect <= 5; redirect++) {
    if (pageOrigin && new URL(selectedUrl).origin !== pageOrigin) return err(networkError('Selected page redirected outside the website origin; it was not fetched.'));
    const result = await fetchDocument(selectedUrl, { timeoutMs, maxBytes,
      init: { method: 'GET', redirect: pageOrigin ? 'manual' : 'follow', headers: { Accept: 'text/html,application/javascript,*/*' } } });
    if (!result.ok) return result;
    if (pageOrigin && [301, 302, 303, 307, 308].includes(result.value.status) && result.value.headers.get('location')) {
      selectedUrl = new URL(result.value.headers.get('location')!, selectedUrl).href;
      continue;
    }
    if (result.value.status < 200 || result.value.status >= 300) return err(networkError(`Resource returned HTTP ${result.value.status}.`, result.value.status));
    return ok({ body: result.value.bodyText, finalUrl: result.value.url, status: result.value.status });
  }
  return err(networkError('Selected page exceeded five redirects.'));
}

function normalizeUrl(input: string): string | null {
  const trimmed = input.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const u = new URL(withScheme);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

function resolveUrl(raw: string, base: string): string | null {
  try {
    return new URL(raw, base).toString();
  } catch {
    return null;
  }
}
