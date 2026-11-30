import { detectKeys, credentialFindings } from '../../domain/exposure.js';
import type { Severity, WebFinding } from '../../domain/finding.js';
import { fetchDocument, type FetchedDocument } from '../../net/fetch.js';

/**
 * Website-level security checks that apply to any site (not just Supabase).
 * GET-based configuration checks with bounded reads. No target write APIs.
 * Intended for sites the operator owns or is authorized to test.
 */

export interface WebScanResult {
  readonly findings: readonly WebFinding[];
  readonly finalUrl: string;
  readonly reachable: boolean;
  readonly notes: readonly string[];
}

const TIMEOUT_MS = 15_000;
const MAX_HTML_BYTES = 3_000_000;

export async function scanWebSecurity(siteUrl: string, onDocument?: (text:string,url:string)=>void): Promise<WebScanResult> {
  const normalized = normalizeUrl(siteUrl);
  const notes: string[] = [];
  if (!normalized) return { findings: [], finalUrl: siteUrl, reachable: false, notes: ['Invalid HTTP(S) website URL.'] };

  const main = await fetchDoc(normalized, notes);
  if (!main) return { findings: [], finalUrl: normalized, reachable: false, notes };

  const origin = new URL(main.finalUrl).origin;
  onDocument?.(main.body,main.finalUrl);
  const findings: WebFinding[] = [];

  findings.push(...checkSecurityHeaders(main.headers, main.finalUrl));
  findings.push(...checkCookies(main.headers));
  findings.push(...scanInlineSecrets(main.body));

  const [cors, files, maps] = await Promise.all([
    checkCors(main.finalUrl, notes),
    checkExposedPaths(origin, notes, onDocument),
    checkSourceMaps(main.body, main.finalUrl, notes, onDocument),
  ]);
  findings.push(...cors, ...files, ...maps);

  findings.sort((a, b) => sevRank(a.severity) - sevRank(b.severity));
  return { findings, finalUrl: main.finalUrl, reachable: true, notes };
}

// ---- Next.js image optimizer (SSRF / open image proxy) ----------------------

async function checkNextImageOptimizer(origin: string, notes: string[]): Promise<WebFinding[]> {
  const external = 'https://example.com/favicon.ico';
  const url = `${origin}/_next/image?url=${encodeURIComponent(external)}&w=64&q=75`;
  const res = await safeFetch(url, undefined, notes);
  if (!res) return [];
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (res.status >= 200 && res.status < 300 && ct.startsWith('image/')) {
    return [mk('nextjs', 'medium', 'Next.js image optimizer proxies arbitrary external URLs',
      'The `/_next/image` optimizer fetched an unrelated external URL and returned it as an image. Overly-broad `remotePatterns`/`domains` turn the optimizer into an open image proxy and a potential SSRF vector.',
      `GET /_next/image?url=${external}&w=64&q=75 → HTTP ${res.status}, ${ct}`,
      'Restrict `images.remotePatterns`/`images.domains` in next.config to only the hosts you serve images from.')];
  }
  return [];
}

/** Deep-mode check: probe the API routes REA discovered (GET only). */
export async function scanReaApiRoutes(origin: string, apiPaths: readonly string[], notes: string[] = []): Promise<WebFinding[]> {
  const out: WebFinding[] = [];
  const paths = [...new Set(apiPaths)].filter((p) => p.startsWith('/api/')).slice(0, 15);
  await Promise.all(paths.map(async (path) => {
    const resolved = new URL(path, origin);
    if (resolved.origin !== origin || !resolved.pathname.startsWith('/api/')) return;
    const res = await safeFetch(resolved.toString(), undefined, notes);
    if (!res) return;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    const body = await readBounded(res, 2000);
    // Only flag a leaked stack trace — that is an actual information-disclosure
    // issue. A reachable route or plain error is not, so we stay quiet on it.
    if (res.status >= 500 && /at\s+\/|\.js:\d+|\bstack\b|Error:\s|node_modules|\/_next\/server/i.test(body)) {
      out.push(mk('api-route', 'medium', `API route ${path} leaks a stack trace`,
        `The API route ${path} returned HTTP ${res.status} with a server stack trace, disclosing internal paths/framework details to any unauthenticated caller.`,
        `GET ${path} → HTTP ${res.status} with stack-trace-like body: ${truncate(body.replace(/\s+/g, ' '), 140)}`,
        'Return a generic error; disable verbose error output in production.'));
    }
  }));
  return out;
}

// ---- security headers -------------------------------------------------------

function checkSecurityHeaders(h: Headers, finalUrl: string): WebFinding[] {
  const out: WebFinding[] = [];
  const isHttps = finalUrl.startsWith('https://');
  const get = (n: string) => h.get(n);

  const csp = get('content-security-policy');
  if (!csp) {
    out.push(mk('headers', 'medium', 'Missing Content-Security-Policy',
      'The site sends no CSP header, so the browser has no all-list for scripts/styles — the main defense-in-depth against XSS is absent.',
      'Response has no `Content-Security-Policy` header.',
      'Add a CSP, e.g. `default-src \'self\'; script-src \'self\'`, tightened to your app.'));
  } else if (/unsafe-inline|unsafe-eval/i.test(csp)) {
    out.push(mk('headers', 'low', 'Weak Content-Security-Policy',
      'The CSP allows `unsafe-inline`/`unsafe-eval`, which significantly weakens its XSS protection.',
      `CSP contains: ${truncate(csp, 160)}`,
      'Remove `unsafe-inline`/`unsafe-eval`; use nonces or hashes for inline scripts.'));
  }

  if (isHttps && !get('strict-transport-security')) {
    out.push(mk('headers', 'medium', 'Missing HSTS',
      'No `Strict-Transport-Security` header, so browsers may still try plaintext HTTP and be downgraded.',
      'Response has no `Strict-Transport-Security` header.',
      'Add `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`.'));
  }

  const xfo = get('x-frame-options');
  const frameAncestors = csp && /frame-ancestors/i.test(csp);
  if (!xfo && !frameAncestors) {
    out.push(mk('headers', 'medium', 'Clickjacking: framing not restricted',
      'Neither `X-Frame-Options` nor a CSP `frame-ancestors` directive is set, so the page can be embedded in an attacker\'s iframe (clickjacking).',
      'No `X-Frame-Options` header and no CSP `frame-ancestors`.',
      'Add `X-Frame-Options: DENY` (or `frame-ancestors \'none\'` in CSP).'));
  }

  // Only flag version disclosure when an actual version number is leaked in
  // X-Powered-By (CVE-targetable) — not generic "Server: cloudflare" trivia.
  const powered = get('x-powered-by') ?? '';
  const versionMatch = powered.match(/[0-9]+\.[0-9]+(?:\.[0-9]+)?/);
  if (versionMatch) {
    out.push(mk('disclosure', 'low', 'Software version disclosed',
      `The server leaks a specific version (${powered}), letting an attacker look up version-specific CVEs.`,
      `X-Powered-By: ${powered}`,
      'Remove the version from `X-Powered-By` (in Next.js set `poweredByHeader: false`).'));
  }
  return out;
}

// ---- cookies ----------------------------------------------------------------

function checkCookies(h: Headers): WebFinding[] {
  const out: WebFinding[] = [];
  const cookies = typeof h.getSetCookie === 'function' ? h.getSetCookie() : [];
  for (const c of cookies) {
    const name = c.split('=', 1)[0] ?? 'cookie';
    const low = c.toLowerCase();
    const missing: string[] = [];
    if (!/;\s*secure/i.test(low)) missing.push('Secure');
    if (!/;\s*httponly/i.test(low)) missing.push('HttpOnly');
    if (!/;\s*samesite/i.test(low)) missing.push('SameSite');
    if (missing.length) {
      const looksSessiony = /sess|auth|token|sb-|jwt|id/i.test(name);
      out.push(mk('cookies', looksSessiony && missing.includes('HttpOnly') ? 'medium' : 'low',
        `Cookie "${name}" missing ${missing.join(', ')}`,
        `A cookie is set without ${missing.join('/')}, weakening its protection (HttpOnly blocks JS theft, Secure forces HTTPS, SameSite limits CSRF).`,
        `Set-Cookie: ${name}=<masked>; ${truncate(c.split(';').slice(1).join(';'), 120)}`,
        `Add the ${missing.join(', ')} attribute(s) to this cookie.`));
    }
  }
  return out;
}

// ---- inline secrets ---------------------------------------------------------

function scanInlineSecrets(html: string): WebFinding[] { return credentialFindings(detectKeys(html, 'page source')); }

// ---- CORS -------------------------------------------------------------------

async function checkCors(finalUrl: string, notes: string[]): Promise<WebFinding[]> {
  const evil = 'https://evil.example';
  const res = await safeFetch(finalUrl, { headers: { Origin: evil } }, notes);
  if (!res) return [];
  const acao = res.headers.get('access-control-allow-origin');
  const acac = (res.headers.get('access-control-allow-credentials') ?? '').toLowerCase() === 'true';
  if (!acao) return [];
  // Only actionable when credentials are allowed with a reflected origin — that
  // lets any site read authenticated responses. Plain wildcard on public data
  // is not exploitable, so we don't report it.
  if (acao === evil && acac) {
    return [mk('cors', 'high', 'CORS reflects arbitrary origin with credentials',
      'The server reflected the supplied Origin and allows credentials. Review authenticated endpoints and cookie rules to establish whether private responses can be read cross-origin.',
      `Sent Origin: ${evil} → Access-Control-Allow-Origin: ${acao}; Allow-Credentials: true`,
      'Never reflect arbitrary origins with credentials. Allow-list exact trusted origins.')];
  }
  return [];
}

// ---- exposed files ----------------------------------------------------------

const SENSITIVE_PATHS: Array<{ path: string; label: string; sig?: RegExp }> = [
  { path: '/.env', label: '.env file', sig: /[A-Z0-9_]+=/ },
  { path: '/.env.local', label: '.env.local file', sig: /[A-Z0-9_]+=/ },
  { path: '/.env.production', label: '.env.production file', sig: /[A-Z0-9_]+=/ },
  { path: '/.git/HEAD', label: 'Git repository (.git exposed)', sig: /ref:\s*refs\// },
  { path: '/.git/config', label: 'Git config', sig: /\[core\]/ },
  { path: '/config.json', label: 'config.json' },
  { path: '/backup.sql', label: 'SQL backup', sig: /(CREATE TABLE|INSERT INTO)/i },
  { path: '/.DS_Store', label: '.DS_Store' },
  { path: '/.vercel/project.json', label: 'Vercel project config', sig: /projectId/ },
];

async function checkExposedPaths(origin: string, notes: string[], onDocument?: (text:string,url:string)=>void): Promise<WebFinding[]> {
  const out: WebFinding[] = [];
  await Promise.all(SENSITIVE_PATHS.map(async ({ path, label, sig }) => {
    const res = await safeFetch(origin + path, undefined, notes);
    if (!res || res.status < 200 || res.status >= 300) return;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    // Skip SPA catch-alls that return the HTML app for everything.
    if (ct.includes('text/html')) return;
    const body = await readBounded(res, 4000);
    onDocument?.(body,origin+path);
    if (sig && !sig.test(body)) return;
    out.push(...credentialFindings(detectKeys(body, path)));
    out.push(mk('exposed-file', 'info', `Exposed ${label}`,
      `${label} is served publicly at ${path} — it should never be reachable.`,
      `GET ${path} → HTTP ${res.status}, ${ct || 'unknown type'}`,
      `Block ${path} at the server/CDN and remove it from the deploy output.`));
  }));
  return out;
}

// ---- source maps ------------------------------------------------------------

async function checkSourceMaps(html: string, baseUrl: string, notes: string[], onDocument?: (text:string,url:string)=>void): Promise<WebFinding[]> {
  const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+\.js)["']/gi)]
    .map((m) => resolve(m[1]!, baseUrl))
    .filter((u): u is string => !!u)
    .slice(0, 6);
  const out:WebFinding[]=[];
  for (const js of scripts) {
    const res = await safeFetch(js + '.map', undefined, notes);
    if (res && res.status >= 200 && res.status < 300) {
      const body = await readBounded(res, MAX_HTML_BYTES);
      if (/"version"\s*:\s*3|"sources"\s*:/.test(body)) {
        onDocument?.(body,js+'.map');
        try {const parsed=JSON.parse(body) as {sourcesContent?:unknown[]};for(const source of parsed.sourcesContent ?? [])if(typeof source==='string')onDocument?.(source,js+'.map');} catch {}
        out.push(...credentialFindings(detectKeys(body,js+'.map')));
        out.push(mk('source-maps', 'info', 'Source maps are publicly accessible',
          'Source maps expose source locations and may include original code. Publishing them can be intentional; review embedded source for information you intended to keep private.',
          `GET ${new URL(js).pathname}.map → HTTP ${res.status} (valid source map)`,
          'Review embedded source for unintended secrets. Source map availability alone is not a vulnerability.'));
      }
    }
  }
  return out;
}

// ---- helpers ----------------------------------------------------------------

interface Doc { headers: Headers; body: string; finalUrl: string; }

async function fetchDoc(url: string, notes: string[]): Promise<Doc | null> {
  const res = await safeFetch(url, undefined, notes);
  if (!res) return null;
  const body = await readBounded(res, MAX_HTML_BYTES);
  return { headers: res.headers, body, finalUrl: res.url || url };
}

async function safeFetch(url: string, init?: RequestInit, notes: string[] = []): Promise<FetchedDocument | null> {
  const result = await fetchDocument(url, { timeoutMs: TIMEOUT_MS, maxBytes: MAX_HTML_BYTES,
    init: { redirect: 'follow', ...init } });
  if (!result.ok) { notes.push(`${new URL(url).pathname}: ${result.error.detail}`); return null; }
  if (result.value.status >= 500 || result.value.status === 429) notes.push(`${new URL(url).pathname}: HTTP ${result.value.status}; check may be incomplete.`);
  return result.value;
}

async function readBounded(res: FetchedDocument, maxBytes: number): Promise<string> {
  return res.bodyText.slice(0, maxBytes);
}

function normalizeUrl(input: string): string | null {
  const t = input.trim();
  const withScheme = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(withScheme);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !u.username && !u.password ? u.toString() : null;
  } catch { return null; }
}

function resolve(raw: string, base: string): string | null {
  try { return new URL(raw, base).toString(); } catch { return null; }
}

function mk(category: string, severity: Severity, title: string, summary: string, evidence: string, recommendation: string): WebFinding {
  return { id: `web:${category}:${title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}`, severity, category, title, summary, evidence, recommendation, disposition: 'diagnostic' };
}

function truncate(s: string, n: number): string { return s.length > n ? s.slice(0, n) + '…' : s; }
function maskSecret(s: string): string { return s.length > 12 ? s.slice(0, 6) + '…' + s.slice(-3) : s; }
function sevRank(s: Severity): number { return { critical: 0, high: 1, medium: 2, low: 3, info: 4 }[s]; }
