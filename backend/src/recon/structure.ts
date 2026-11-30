import type { PageStructure, ScriptStructure, SiteCall, SiteStructure } from '../domain/structure.js';
import { extractBuckets, extractRpcs, extractTables } from './extract.js';

/** Request URLs retain path and parameter names, never query values or URL credentials. */
export function describeUrl(input: string, base?: string): { url: string; queryParameters: string[] } | null {
  try {
    const url = new URL(input, base);
    if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return null;
    return { url: url.origin + url.pathname, queryParameters: [...new Set(url.searchParams.keys())] };
  } catch { return null; }
}

export function codeCall(target: string, source: string, mechanism: string, line: number | null = null,
  method: string | null = null, producer: SiteCall['producer'] = 'literal'): SiteCall | null {
  const described = describeUrl(target, source);
  // Bare strings from libraries (e.g. "url") are not known endpoints.
  if (!described || !/^(?:https?:\/\/|\/)/i.test(target)) return null;
  return { kind: 'http', target: described.url, method, status: null, evidence: 'code', producer, source: describeUrl(source)?.url ?? source,
    line, queryParameters: described.queryParameters, mechanism };
}

export function dedupeCalls(calls: readonly SiteCall[]): SiteCall[] {
  const byKey = new Map<string, SiteCall>();
  for (const call of calls) {
    const key = JSON.stringify([call.evidence, call.kind, call.target, call.method, call.source, call.line, call.status, call.pageUrl, call.purpose, call.prefetch]);
    const previous = byKey.get(key);
    if (!previous || previous.producer === 'literal' && call.producer === 'rea') byKey.set(key, call);
  }
  return [...byKey.values()];
}

/** Literal matches remain code references; loaded shared bundles do not prove execution. */
export function extractScriptStructure(text: string, source: string, pageUrl: string): ScriptStructure {
  const calls: SiteCall[] = [];
  const siteOrigin = new URL(pageUrl).origin;
  const addHttp = (value: string, mechanism: string, index: number, method: string | null) => {
    // Relative API paths resolve against the page, not the bundle directory.
    const resolved = value.startsWith('/') ? new URL(value, siteOrigin).href : value;
    const call = codeCall(resolved, source, mechanism, text.slice(0, index).split('\n').length, method);
    if (call) calls.push(call);
  };
  for (const match of text.matchAll(/\bfetch\s*\(\s*["'`]([^"'`]+)["'`]/g)) {
    addHttp(match[1]!, 'Literal fetch target; HTTP method unverified', match.index!, null);
  }
  for (const match of text.matchAll(/\.(get|post|put|patch|delete|head|options)\s*\(\s*["'`]([^"'`]+)["'`]/gi)) {
    addHttp(match[2]!, `Literal .${match[1]} call; client identity unverified`, match.index!, match[1]!.toUpperCase());
  }
  const credsOrigin = text.match(/https?:\/\/[a-z0-9-]+\.supabase\.(?:co|in)/i)?.[0] ?? null;
  for (const [kind, targets] of [['table', extractTables(text, credsOrigin)], ['rpc', extractRpcs(text)], ['storage', extractBuckets(text)]] as const) {
    for (const target of targets) calls.push({ kind, target, method: null, status: null, evidence: 'code', producer: 'literal',
      source: describeUrl(source)?.url ?? source, line: null, queryParameters: [], mechanism: `Literal Supabase-style ${kind} reference; execution unverified` });
  }
  const unique = dedupeCalls(calls);
  return { url: describeUrl(source)?.url ?? source, calls: unique.slice(0, 250), imports: [], modules: [],
    limitations: unique.length > 250 ? ['Literal code reference inventory reached 250 references; additional references were omitted.'] : [] };
}

function decodeHtml(text: string): string {
  return text.replace(/&(?:amp|quot|apos|lt|gt|#39);/g, value => ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>', '&#39;': "'" }[value] ?? value));
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1]!.toLowerCase()] = decodeHtml(m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}

export function pageFromHtml(html: string, pageUrl: string, status: number): PageStructure {
  const origin = new URL(pageUrl).origin;
  const scripts = new Set<string>();
  const links = new Set<string>();
  const forms: { action: string; method: string }[] = [];
  const calls: SiteCall[] = [];
  // Ignore script bodies/comments when reading navigation markup.
  const markup = html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, tag => tag.slice(0, tag.indexOf('>') + 1));
  for (const tag of markup.matchAll(/<(a|script|form)\b[^>]*>/gi)) {
    const attrs = attributes(tag[0]);
    const kind = tag[1]!.toLowerCase();
    const raw = kind === 'a' ? attrs['href'] : kind === 'script' ? attrs['src'] : attrs['action'] ?? pageUrl;
    const url = raw ? describeUrl(raw, pageUrl) : null;
    if (!url) continue;
    if (kind === 'script') scripts.add(url.url);
    if (kind === 'a' && new URL(url.url).origin === origin) links.add(url.url);
    if (kind === 'form') forms.push({ action: url.url, method: (attrs['method'] ?? 'GET').toUpperCase() });
  }
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!attributes('<script ' + m[1] + '>')['src']) calls.push(...extractScriptStructure(m[2]!, pageUrl, pageUrl).calls);
  }
  const title = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return { url: describeUrl(pageUrl)!.url, title: title ? decodeHtml(title.replace(/<[^>]*>/g, '').trim()).slice(0, 160) : null,
    status, capture: 'html', scripts: [...scripts].slice(0, 150), links: [...links].slice(0, 100), forms: forms.slice(0, 30), calls: dedupeCalls(calls),
    limitations: ['HTML navigation and literal references only; browser requests have not been observed for this page.'] };
}

export function assembleStructure(pages: readonly PageStructure[], scripts: readonly ScriptStructure[], routes: readonly string[] = [],
  fingerprints: readonly string[] = [], limitations: readonly string[] = []): SiteStructure {
  const scriptMap = new Map<string, ScriptStructure>();
  for (const script of scripts) {
    const previous = scriptMap.get(script.url);
    scriptMap.set(script.url, { url: script.url, calls: dedupeCalls([...(previous?.calls ?? []), ...script.calls]),
      imports: [...new Set([...(previous?.imports ?? []), ...script.imports])], modules: [...new Set([...(previous?.modules ?? []), ...script.modules])],
      limitations: [...new Set([...(previous?.limitations ?? []), ...script.limitations])] });
  }
  const enriched = pages.map(page => ({ ...page, calls: dedupeCalls([...page.calls, ...page.scripts.flatMap(url => scriptMap.get(url)?.calls ?? [])]) }));
  const observed = enriched.flatMap(page => page.calls.filter(c => c.evidence === 'network'));
  const backendCalls = observed.filter(c => /\.supabase\.(co|in)\//i.test(c.target));
  const sameOriginApi = observed.filter(c => { try { return new URL(c.target).origin === new URL(enriched[0]!.url).origin && new URL(c.target).pathname.startsWith('/api/'); } catch { return false; } });
  const pageData = observed.filter(c => c.purpose === 'page-data');
  const telemetry = observed.filter(c => c.purpose === 'telemetry');
  const technologies = [...new Set(fingerprints)].map(name => ({ name, basis: 'REA static bundle fingerprint (inferred)' }));
  if ([...scriptMap.keys()].some(url => url.includes('/_next/'))) technologies.push({ name: 'Next.js', basis: 'Next.js script paths observed' });
  if (backendCalls.length || scripts.some(s => s.calls.some(c => c.kind !== 'http'))) technologies.push({ name: 'Supabase-style client', basis: backendCalls.length ? 'Browser requests to a Supabase origin' : 'Supabase-style table/RPC/Storage literals in code (inferred)' });
  const insights: { title: string; detail: string }[] = [];
  if (backendCalls.length) insights.push({ title: 'The browser talks directly to Supabase', detail: `${backendCalls.length} distinct request record(s) to Supabase were observed during page loads. See each page for the endpoint, method, status, and initiating script.` });
  if (sameOriginApi.length) insights.push({ title: 'Pages use same-origin API routes', detail: `${sameOriginApi.length} observed call(s) use /api/ on the website origin. Their server implementation and downstream services are outside browser visibility.` });
  if (pageData.length) insights.push({ title: 'The client loads page data separately', detail: `${pageData.length} observed request pattern(s) have Next.js RSC/page-data markers. ${pageData.filter(c => c.prefetch).length} carry an explicit prefetch header. These are framework page-data requests rather than a verified custom API registry.` });
  if (telemetry.length) insights.push({ title: 'Browser telemetry is present', detail: `${telemetry.length} request pattern(s) match Cloudflare's telemetry URL. The endpoint classification is inferred from the URL; request bodies are not retained.` });
  if (!backendCalls.length && scripts.some(s => s.calls.some(c => c.kind !== 'http'))) insights.push({ title: 'Backend usage appears in code, without observed Supabase requests', detail: 'Table, RPC, or Storage references occur in the inspected scripts. ' + (enriched.some(p => p.capture === 'browser') ? 'No direct request to a Supabase origin was observed during these capture windows; login, interactions, or other pages may trigger them.' : 'Enable Explore with REA to capture browser requests; static references alone do not establish runtime behavior.') });
  const shared = [...scriptMap.keys()].filter(url => enriched.filter(p => p.scripts.includes(url)).length > 1);
  if (shared.length) insights.push({ title: 'Pages share client bundles', detail: `${shared.length} script(s) appear on multiple inspected pages. A reference in a shared script does not establish which page or user action executes it.` });
  const linked = new Set(enriched.flatMap(p => p.links));
  const visited = new Set(enriched.map(p => p.url));
  const unvisited = [...linked].filter(url => !visited.has(url));
  if (unvisited.length) insights.push({ title: 'More pages are linked from the inspected pages', detail: `${unvisited.length} linked page URL(s) were not inspected. Add selected paths to the pages field to compare their behavior.` });
  if (!observed.length) insights.push(enriched.some(p => p.capture === 'browser') ? { title: 'No API requests captured in this observation window', detail: 'Code references may still show intended integrations. Requests gated by login, clicks, forms, or later timers have not been exercised.' } : { title: 'Browser requests have not been captured', detail: 'This is an HTML/code-only report. Enable Explore with REA to capture actual page-load requests.' });
  const routeReferences = [...new Set(routes.map(route => {
    const described = describeUrl(route, enriched[0]?.url);
    if (!described) return route.split(/[?#]/)[0]!;
    return route.startsWith('/') ? new URL(described.url).pathname : described.url;
  }))];
  return { pages: enriched, scripts: [...scriptMap.values()], routeReferences: routeReferences.slice(0, 1000),
    technologies: [...new Map(technologies.map(t => [t.name.toLowerCase(), t])).values()], insights,
    limitations: [...new Set(['Only explicitly selected public page loads are inspected. No login, form submission, or clicks are performed.',
      'Network metadata excludes headers and bodies. URL query values and credentials are omitted; parameter names remain available.',
      'Code references and technology hints do not establish execution or server-side architecture.',
      ...(routeReferences.length > 1000 ? ['Route inventory reached 1,000 references; additional references were omitted.'] : []),
      ...scripts.flatMap(s => s.limitations.map(limit => `${s.url}: ${limit}`)), ...limitations])] };
}
