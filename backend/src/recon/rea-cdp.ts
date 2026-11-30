import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type AuditError, err, ok, type Result } from '../domain/result.js';
import { extractBuckets, extractRpcs, extractSupabaseCreds, extractTables } from './extract.js';
import { fetchDocument } from '../net/fetch.js';
import { cleanupBrowser, stopChild } from './browser-cleanup.js';
import type { SupabaseKey } from '../domain/target.js';
import type { PageStructure, ScriptStructure } from '../domain/structure.js';
import { captureOwnedPage } from './page-capture.js';
import { assembleStructure, codeCall, describeUrl, extractScriptStructure } from './structure.js';

/**
 * Deep recon via REA's browser bundle analysis. Unlike the lightweight fetch
 * recon (which only sees scripts linked in the initial HTML), this launches a
 * headless Chromium, lets the SPA load, and runs REA's `analyze-web-bundle`
 * over every script the page actually loaded. REA returns the app's API
 * endpoints, routes, source-map status and framework fingerprints — surface the
 * static crawler cannot reach.
 *
 * Opt-in and heavier: requires REA (the local clone) and a Chromium browser.
 */

export interface ReaDeepResult {
  readonly page: PageStructure | null;
  readonly scriptDetails: readonly ScriptStructure[];
  readonly structureWarnings: readonly string[];
  readonly keys: readonly SupabaseKey[];
  readonly scriptsObserved: number;
  readonly scriptsAnalyzed: number;
  /** URL-ish endpoints the app calls (fetch/get/post targets). */
  readonly endpoints: readonly string[];
  /** App routes referenced in code (e.g. /_next/image, /api/*). */
  readonly routes: readonly string[];
  /** Paths that look like server API routes (/api/...). */
  readonly apiPaths: readonly string[];
  readonly sourceMapsAvailable: boolean;
  readonly fingerprints: readonly string[];
  /** URLs of every script the live browser loaded (from REA's chunk graph). */
  readonly scriptUrls: readonly string[];
  /** Supabase table/bucket/rpc names extracted from ALL loaded scripts — real usage, not guesses. */
  readonly tables: readonly string[];
  readonly buckets: readonly string[];
  readonly rpcs: readonly string[];
  /** Supabase creds recovered from the full script set (may fill gaps the fetch recon missed). */
  readonly supabaseUrl: string | null;
  readonly anonKey: string | null;
  readonly warnings: readonly string[];
  readonly incomplete: boolean;
  readonly cleanupWarnings: readonly string[];
}

export interface ReaDeepOptions {
  /** How to invoke REA, as argv (e.g. ['node', 'C:/Users/m/rea/scripts/rea.mjs']). */
  readonly reaCmd?: readonly string[];
  /** Path to a Chromium-based browser executable. */
  readonly browserPath?: string;
  readonly timeoutMs?: number;
  readonly observationMs?: number;
}

const DEFAULT_TIMEOUT = 90_000;

export async function reaDeepScan(siteUrl: string, options: ReaDeepOptions = {}): Promise<Result<ReaDeepResult, AuditError>> {
  let reaCmd: readonly string[];
  try { reaCmd = resolveReaCmd(options.reaCmd); }
  catch (cause) { return err({ kind: 'recon-failed', detail: cause instanceof Error ? cause.message : String(cause) }); }
  const browser = resolveBrowser(options.browserPath);
  if (!browser) {
    return err({ kind: 'recon-failed', detail: 'No Chromium browser found for deep scan. Set browserPath (Edge/Chrome).' });
  }

  const profileDir = mkdtempSync(join(tmpdir(), 'baas-cdp-'));
  let child: ChildProcess | null = null;
  const cleanupWarnings: string[] = [];
  try {
    child = spawn(browser, [
      '--headless=new',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      siteUrl,
    ], { stdio: 'ignore', windowsHide: true });
    let launchError: Error | null = null;
    child.on('error', error => { launchError = error; });

    // Windows launchers can exit after handing the browser off. Wait for its CDP identity.
    const port = await waitForDevToolsPort(profileDir, 20_000, () => launchError !== null);
    if (launchError) return err({ kind: 'recon-failed', detail: 'Could not launch the configured browser.' });
    if (!port) return err({ kind: 'recon-failed', detail: 'Browser did not expose a CDP port in time.' });

    const endpoint = `http://127.0.0.1:${port}`;
    // Give the SPA a moment to load its chunks before REA observes.
    await delay(2500);

    const targetId = await findPageTarget(endpoint, siteUrl);
    if (!targetId) return err({ kind: 'recon-failed', detail: 'No matching page target found in the browser.' });
    const pageCapture = await captureOwnedPage(endpoint, targetId, siteUrl, options.observationMs ?? 3500);

    const args = [
      'analyze-web-bundle',
      endpoint,
      targetId,
      '--fetch-source-maps',
      '--observation-ms',
      String(options.observationMs ?? 3000),
      '--format',
      'json',
    ];
    const out = await runRea(reaCmd, args, options.timeoutMs ?? DEFAULT_TIMEOUT);
    if (!out.ok) return err({ kind: 'recon-failed', detail: out.error.detail,
      ...(pageCapture.ok ? { structure: assembleStructure([pageCapture.value], [], [], [], ['REA bundle analysis failed; captured page requests were retained.']) } : {}) });

    const parsed = parseReaBundle(out.value, siteUrl);
    if (!parsed.ok) return err({ kind: 'recon-failed', detail: parsed.error.detail,
      ...(pageCapture.ok ? { structure: assembleStructure([pageCapture.value], [], [], [], ['REA bundle output was invalid; captured page requests were retained.']) } : {}) });

    // Fetch every script the browser actually loaded and extract the real
    // table/bucket/rpc usage + Supabase creds from the full set. This is the
    // payoff over the static crawler, which only sees initial-HTML scripts.
    const scanned = await fetchAndExtract(parsed.value.scriptUrls, siteUrl);
    return ok({ ...parsed.value, ...scanned, page: pageCapture.ok ? pageCapture.value : null,
      scriptDetails: [...parsed.value.scriptDetails, ...scanned.scriptDetails],
      structureWarnings: pageCapture.ok ? [] : [`Browser request capture unavailable: ${pageCapture.error.detail}`],
      cleanupWarnings, incomplete: parsed.value.incomplete || scanned.incomplete,
      warnings: [...parsed.value.warnings, ...scanned.warnings] });
  } catch (cause) {
    return err({ kind: 'recon-failed', detail: cause instanceof Error ? cause.message : String(cause) });
  } finally {
    try { cleanupWarnings.push(...await cleanupBrowser(profileDir, child)); }
    catch { cleanupWarnings.push(`Browser cleanup failed; analysis was retained. Profile: ${profileDir}`); }
  }
}

export function parseReaBundle(stdout: string, pageUrl?: string): Result<ReaDeepResult, AuditError> {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch {
    return err({ kind: 'recon-failed', detail: 'REA output was not JSON.' });
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return err({ kind: 'recon-failed', detail: 'REA returned no result object.' });
  const envelope = doc as Record<string, unknown>;
  if (envelope['ok'] === false || envelope['error'] !== undefined) return err({ kind: 'recon-failed', detail: 'REA returned an error, not an analysis.' });
  const data = envelope['ok'] === true && typeof envelope['data'] === 'object' && envelope['data'] !== null ? envelope['data'] as Record<string, unknown> : envelope;
  const nr = data['normalized_result'] ?? data;
  if (typeof nr !== 'object' || nr === null) {
    return err({ kind: 'recon-failed', detail: 'REA output missing normalized_result.' });
  }
  const record = nr as Record<string, unknown>;
  const capture = (record['capture'] ?? {}) as Record<string, unknown>;
  const obs = (record['observations'] ?? {}) as Record<string, unknown>;
  if (!Number.isSafeInteger(capture['scripts_observed']) || !Number.isSafeInteger(capture['scripts_analyzed']) ||
    Number(capture['scripts_observed']) < 0 || Number(capture['scripts_analyzed']) < 0 ||
    Number(capture['scripts_analyzed']) > Number(capture['scripts_observed']) ||
    !Array.isArray(obs['endpoints']) || !Array.isArray(obs['routes'])) {
    return err({ kind: 'recon-failed', detail: 'REA output does not match the browser bundle analysis contract.' });
  }
  const inferences = Array.isArray(record['inferences']) ? (record['inferences'] as Array<Record<string, unknown>>) : [];

  const endpoints = valuesOf(obs['endpoints']);
  const routes = valuesOf(obs['routes']);
  const apiPaths = [...new Set([...endpoints, ...routes].filter((v) => v.startsWith('/api/')))];

  const sm = (obs['source_maps'] ?? {}) as Record<string, unknown>;
  const sourceMapsAvailable = Array.isArray(sm['items']) && sm['items'].some(item => item && typeof item === 'object' &&
    ['included', 'partial'].includes((item as Record<string, unknown>)['status'] as string) &&
    typeof (item as Record<string, unknown>)['artifact'] === 'object' && (item as Record<string, unknown>)['artifact'] !== null);

  const fingerprints = [
    ...new Set(
      inferences
        .filter((i) => i && typeof i === 'object' && i['kind'] === 'vendor_fingerprint' && typeof i['value'] === 'string')
        .map((i) => i['value'] as string),
    ),
  ];

  // Every script URL the live browser loaded, from REA's chunk graph.
  const chunks = (obs['chunks'] ?? {}) as Record<string, unknown>;
  if (!Array.isArray(chunks['nodes']) || chunks['nodes'].some(n => !n || typeof n !== 'object' || typeof (n as Record<string, unknown>)['url'] !== 'string')) {
    return err({ kind: 'recon-failed', detail: 'REA output lacks the observed script inventory.' });
  }
  const nodes = chunks['nodes'] as Array<Record<string, unknown>>;
  const scriptUrls = [
    ...new Set(nodes.map(n => String(n['url'])).filter(u => /^https?:\/\//.test(u))),
  ];
  const scriptDetails: ScriptStructure[] = nodes.map(node => {
    const url = String(node['url']);
    const key = node['script_key'];
    const calls = (Array.isArray(obs['endpoints']) ? obs['endpoints'] : []).flatMap(item => {
      if (!item || typeof item !== 'object' || typeof item['value'] !== 'string' || !item['location'] ||
        typeof key !== 'string' || item['location']['script_key'] !== key) return [];
      const value = item['value'].startsWith('/') && pageUrl ? new URL(item['value'], pageUrl).href : item['value'];
      const call = codeCall(value, url, `REA AST: ${String(item['mechanism'] ?? 'endpoint reference')}`,
        Number.isInteger(item['location']['line']) ? item['location']['line'] : null, null, 'rea');
      return call ? [call] : [];
    });
    const imports = (Array.isArray(chunks['edges']) ? chunks['edges'] : []).flatMap(edge =>
      edge && typeof edge === 'object' && typeof key === 'string' && edge['from_script_key'] === key && typeof edge['resolved_url'] === 'string'
        ? [describeUrl(edge['resolved_url'])?.url].filter((v): v is string => !!v) : []);
    const modules = (Array.isArray(sm['items']) ? sm['items'] : []).flatMap(item => item && typeof item === 'object' && typeof key === 'string' && item['script_key'] === key &&
      Array.isArray(item['original_sources']) ? item['original_sources'].flatMap((s: Record<string, unknown>) => typeof s?.['source'] === 'string' ? [s['source']] : []) : []);
    return { url: describeUrl(url)?.url ?? url, calls: calls.slice(0, 500), imports: [...new Set(imports)].slice(0, 250), modules: [...new Set(modules)].slice(0, 150),
      limitations: calls.length > 500 || imports.length > 250 || modules.length > 150 ? ['REA source inventory was capped at 500 endpoint references, 250 imports, and 150 module names.'] : [] };
  });

  return ok({
    scriptsObserved: Number(capture['scripts_observed'] ?? 0),
    page: null, scriptDetails, structureWarnings: [],
    scriptsAnalyzed: Number(capture['scripts_analyzed'] ?? 0),
    endpoints: [...new Set(endpoints)],
    routes: [...new Set(routes)],
    apiPaths,
    sourceMapsAvailable,
    fingerprints,
    scriptUrls,
    tables: [],
    buckets: [],
    rpcs: [],
    supabaseUrl: null,
    anonKey: null,
    keys: [],
    cleanupWarnings: [],
    incomplete: Number((record['completeness'] as { parse_failures?: unknown } | null)?.parse_failures ?? 0) > 0 ||
      Number(capture['scripts_analyzed']) < Number(capture['scripts_observed']),
    warnings: [
      ...(Array.isArray(record['limitations']) ? record['limitations'].filter((s): s is string => typeof s === 'string') : []),
      ...(Array.isArray(record['unknowns']) ? record['unknowns'].flatMap(u => u && typeof u === 'object' && typeof u['reason'] === 'string' ? [u['reason']] : []) : []),
      ...(Number(capture['scripts_analyzed']) < Number(capture['scripts_observed']) ? ['REA did not analyze every observed script.'] : []),
    ],
  });
}

/** Fetch all loaded scripts and run the shared extractors over the full text. */
async function fetchAndExtract(scriptUrls: readonly string[], siteUrl: string): Promise<{
  scriptDetails: ScriptStructure[];
  tables: string[];
  buckets: string[];
  rpcs: string[];
  supabaseUrl: string | null;
  anonKey: string | null;
  keys: readonly SupabaseKey[];
  warnings: string[];
  incomplete: boolean;
}> {
  const texts: string[] = [];
  const scriptDetails: ScriptStructure[] = [];
  const warnings: string[] = [];
  if (scriptUrls.length > 150) warnings.push('REA script discovery was capped at 150 URLs; additional scripts were not fetched.');
  const queue = [...scriptUrls].slice(0, 150);
  const workers = Array.from({ length: 8 }, async () => {
    for (;;) {
      const url = queue.shift();
      if (!url) break;
      const body = await fetchScript(url);
      if (body) { texts.push(body); scriptDetails.push(extractScriptStructure(body, url, siteUrl)); }
      else warnings.push('An observed script could not be fetched; backend discovery is partial.');
    }
  });
  await Promise.all(workers);

  const all = texts.join('\n');
  const creds = extractSupabaseCreds(all);
  return {
    scriptDetails,
    tables: extractTables(all, creds.restUrl),
    buckets: extractBuckets(all),
    rpcs: extractRpcs(all),
    supabaseUrl: creds.restUrl,
    anonKey: creds.anonKey,
    keys: creds.keys,
    warnings: [...creds.warnings, ...warnings],
    incomplete: warnings.length > 0,
  };
}

async function fetchScript(url: string): Promise<string | null> {
  const result = await fetchDocument(url, { maxBytes: 8_000_000, init: { redirect: 'follow' } });
  return result.ok && result.value.status >= 200 && result.value.status < 300 ? result.value.bodyText : null;
}

function valuesOf(arr: unknown): string[] {
  if (!Array.isArray(arr)) return [];
  return arr.map((e) => (e && typeof e === 'object' ? String((e as Record<string, unknown>)['value'] ?? '') : String(e))).filter(Boolean);
}

async function findPageTarget(endpoint: string, siteUrl: string): Promise<string | null> {
  let wantedOrigin = '';
  try {
    wantedOrigin = new URL(siteUrl).origin;
  } catch {
    /* ignore */
  }
  for (let i = 0; i < 20; i++) {
    try {
      const res = await fetchDocument(`${endpoint}/json`, { timeoutMs: 2000 });
      if (!res.ok) continue;
      const targets = JSON.parse(res.value.bodyText) as Array<{ type?: string; id?: string; url?: string }>;
      const page = targets.find(t => t.type === 'page' && t.url && new URL(t.url).origin === wantedOrigin);
      if (page?.id) return page.id;
    } catch {
      /* not ready yet */
    }
    await delay(500);
  }
  return null;
}

async function waitForDevToolsPort(profileDir: string, timeoutMs: number, exited: () => boolean): Promise<number | null> {
  const portFile = join(profileDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited()) return null;
    try {
      if (existsSync(portFile)) {
        const line = readFileSync(portFile, 'utf8').split('\n')[0]?.trim();
        const port = line ? Number.parseInt(line, 10) : NaN;
        if (Number.isFinite(port) && port > 0) return port;
      }
    } catch {
      /* ignore */
    }
    await delay(300);
  }
  return null;
}

export function runRea(reaCmd: readonly string[], args: readonly string[], timeoutMs: number): Promise<Result<string, AuditError>> {
  return new Promise((resolve) => {
    const [cmd, ...base] = reaCmd;
    if (!cmd) {
      resolve(err({ kind: 'recon-failed', detail: 'REA command is empty.' }));
      return;
    }
    let stdout = '';
    let settled = false;
    const child = spawn(cmd, [...base, ...args], { shell: false, windowsHide: true });
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      void stopChild(child).then(() => resolve(err({ kind: 'recon-failed', detail: `REA timed out after ${timeoutMs}ms` })));
    }, timeoutMs);
    let outputBytes = 0;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (c: string) => {
      if (settled) return;
      outputBytes += Buffer.byteLength(c);
      if (outputBytes > 32 * 1024 * 1024) {
        settled = true; clearTimeout(timer);
        void stopChild(child).then(() => resolve(err({ kind: 'recon-failed', detail: 'REA output exceeded 32 MiB; analysis is incomplete.' }))); return;
      }
      stdout += c;
    });
    child.stderr?.resume();
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(err({ kind: 'recon-failed', detail: `could not launch REA (${cmd}): ${e.message}` }));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 || stdout.trim().length === 0) {
        resolve(err({ kind: 'recon-failed', detail: `REA failed or produced no output (exit ${code ?? 'null'}). Check its local installation and browser support.` }));
        return;
      }
      resolve(ok(stdout));
    });
  });
}

function resolveReaCmd(explicit?: readonly string[]): readonly string[] {
  if (explicit && explicit.length) return explicit;
  const env = process.env['BAAS_REA_CMD'];
  if (env) {
    const parsed: unknown = JSON.parse(env);
    if (!Array.isArray(parsed) || !parsed.length || parsed.some(s => typeof s !== 'string' || !s)) throw new Error('BAAS_REA_CMD must be a JSON array of executable and arguments.');
    return parsed as string[];
  }
  // Auto-detect the local REA clone next to this project.
  const entry = fileURLToPath(new URL('../../../rea/scripts/rea.mjs', import.meta.url));
  if (existsSync(entry) && existsSync(join(entry, '..', '..', 'dist', 'cli-runtime', 'cli.js'))) return [process.execPath, entry];
  return ['rea'];
}

function resolveBrowser(explicit?: string): string | null {
  if (explicit && existsSync(explicit)) return explicit;
  const env = process.env['BAAS_BROWSER'];
  if (env && existsSync(env)) return env;
  const candidates = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  return null;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
