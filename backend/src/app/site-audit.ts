import { connectionFor, discoverResources, resourceFromUrl } from '../providers/resources.js';
import { captureBrowser } from '../recon/browser.js';
import type { PrivateResource } from '../domain/resource.js';
import { ScanBudget, scanPhase, withScanBudget } from '../net/scan-budget.js';
import { detectKeys, credentialFindings, type DetectedKey } from '../domain/exposure.js';
import type { AuditReport, DeepScanInfo, WebFinding } from '../domain/finding.js';
import { type AuditError, type Result, err, ok } from '../domain/result.js';
import type { SupabaseKey, SupabaseTarget } from '../domain/target.js';
import { normalizeSupabaseOrigin, validateAnonymousKey } from '../providers/supabase/target.js';
import { scanWebSecurity, scanReaApiRoutes } from '../providers/web/scan.js';
import { deriveGcsBuckets, probeGcsBuckets } from '../providers/gcp/storage.js';
import { parseFirebaseConfig, firestoreCollectionCandidates, probeFirestore, rtdbCandidates, probeRtdb } from '../providers/gcp/firebase.js';
import { fetchDocument } from '../net/fetch.js';
import { reconViaFetch } from '../recon/builtin.js';
import { reaDeepScan } from '../recon/rea-cdp.js';
import { runSupabaseAudit, validateAuditScope } from './audit.js';
import { recordAuthorization } from './authorization.js';
import type { PageStructure, ScriptStructure, SiteStructure } from '../domain/structure.js';
import { assembleStructure, describeUrl } from '../recon/structure.js';

export interface SiteAuditOptions {
  readonly networkBudget?: ScanBudget;
  readonly apiReads?: readonly string[];
  readonly restUrl?: string;
  readonly anonKey?: string;
  readonly onlyTables?: readonly string[];
  readonly concurrency?: number;
  readonly seedCommonTables?: boolean;
  readonly deep?: boolean;
  /** Executable path, or a REA .mjs entry point. Never a shell command. */
  readonly reaCommand?: string;
  readonly basis?: string;
  /** Up to four additional same-origin page URLs/paths; no automatic page crawling. */
  readonly extraPages?: readonly string[];
}
export interface SiteAuditResult { readonly report: AuditReport; readonly backend: SupabaseTarget | null; readonly resources: readonly PrivateResource[] }

/** The CLI and dashboard share target selection, web checks, and incomplete coverage. */
export async function runSiteAudit(input: string, options: SiteAuditOptions = {}): Promise<Result<SiteAuditResult, AuditError>> {
  const budget=options.networkBudget ?? new ScanBudget();
  return withScanBudget(budget,()=>runSiteAuditInternal(input,{...options,networkBudget:budget}));
}
async function runSiteAuditInternal(input:string,options:SiteAuditOptions):Promise<Result<SiteAuditResult,AuditError>>{
  let site: URL;
  try {
    site = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
    if (!['http:', 'https:'].includes(site.protocol) || site.username || site.password) throw new Error('Invalid URL');
  } catch { return err({ kind: 'not-supabase', detail: 'Provide a valid HTTP(S) website URL without embedded credentials.' }); }
  let suppliedReads: URL[];
  try {
    if ((options.apiReads?.length ?? 0)>20) throw new Error('At most 20 API read URLs.');
    suppliedReads=(options.apiReads ?? []).map(input=>new URL(input,site));
    if (suppliedReads.some(u=>!resourceFromUrl(u.href,'owner','Owner supplied',[u.origin]))) throw new Error('Only supported HTTP(S) data-read URLs without credentials, action routes or secret query parameters are allowed. RTDB requires a non-root .json path; Firestore requires a known document/collection path.');
  } catch (cause) { return err({kind:'not-supabase',detail:cause instanceof Error?cause.message:'Invalid API read scope.'}); }
  const documents: {text:string;url:string}[]=[];
  const privateResources:PrivateResource[]=[];
  const pageSelection = selectPages(site, options.extraPages ?? []);
  if (!pageSelection.ok) return pageSelection;
  const scope = validateAuditScope(options);
  if (!scope.ok) return scope;
  if (options.basis !== undefined && !options.basis.trim()) return err({ kind: 'unauthorized-target', detail: 'Authorization basis must be non-empty.' });
  const authorization = recordAuthorization(options.basis ?? `Owner-operated scan of ${site.toString()}`);
  const startedAt = new Date().toISOString();
  let backend: SupabaseTarget | null = null;
  const detectedKeys = new Map<string, DetectedKey>();
  const keys = new Map<string, SupabaseKey>();
  let detectedOrigin: string | null = null;
  const recordKeys = (found: readonly SupabaseKey[]) => { for (const key of found) keys.set(key.value, key); };
  if (options.restUrl !== undefined || options.anonKey !== undefined) {
    if (!options.restUrl || !options.anonKey) return err({ kind: 'not-supabase', detail: 'Provide both the Supabase origin and public key, or omit both.' });
    const origin = normalizeSupabaseOrigin(options.restUrl);
    if (!origin.ok) return origin;
    const key = validateAnonymousKey(options.anonKey);
    if (!key.ok) return key;
    backend = { kind: 'supabase', restUrl: origin.value, anonKey: key.value, source: 'cli-flag', originUrl: site.toString() };
    recordKeys([{ kind: key.value.startsWith('sb_publishable_') ? 'publishable' : 'anon', value: key.value }]);
  }

  scanPhase('Checking website responses');
  const web = await scanWebSecurity(site.toString(),(text,url)=>{for(const key of detectKeys(text,describeUrl(url)!.url))detectedKeys.set(key.fingerprint,key);});
  const notes = [...web.notes];
  const coverageNotes: string[] = [];
  const cleanupWarnings: string[] = [];
  const webFindings: WebFinding[] = [...web.findings];
  let incomplete = !web.reachable || web.notes.length > 0;
  let tables: readonly string[] = [];
  let buckets: readonly string[] = [];
  let rpcs: readonly string[] = [];
  let deepScan: DeepScanInfo | undefined;
  const pages = new Map<string, PageStructure>();
  const scripts: ScriptStructure[] = [];
  const routeReferences: string[] = [];
  const fingerprints: string[] = [];
  const structureLimits: string[] = [];
  const recordStructure = (structure: SiteStructure | undefined) => {
    if (!structure) return;
    for (const page of structure.pages) pages.set(page.url, page);
    scripts.push(...structure.scripts);
    routeReferences.push(...structure.routeReferences);
    structureLimits.push(...structure.limitations);
  };
  const recordWarnings = (warnings: readonly string[]) => {
    notes.push(...warnings);

  };

  const selectedPages = [...new Set([web.finalUrl, ...pageSelection.value.map(url => {
    const selected = new URL(url);
    return new URL(selected.pathname + selected.search, new URL(web.finalUrl).origin).href;
  })])];
  if (web.reachable) for (const [pageIndex, pageUrl] of selectedPages.entries()) {
    if(options.networkBudget?.controller.signal.aborted)break;
    scanPhase('Static discovery: page '+(pageIndex+1)+' / '+selectedPages.length);
    const recon = await reconViaFetch(pageUrl, { pageOrigin: new URL(web.finalUrl).origin, onDocument: (text, url) => {
      documents.push({text,url});
      for (const key of detectKeys(text, describeUrl(url)!.url)) detectedKeys.set(key.fingerprint, key);
    } });
    if (recon.ok) {
      recordStructure(recon.value.structure);
      incomplete ||= recon.value.incomplete;
      coverageNotes.push(...recon.value.coverageNotes);
      recordWarnings(recon.value.warnings);
      recordKeys(recon.value.keys);
      detectedOrigin ??= recon.value.restUrl;
      const origin = normalizeSupabaseOrigin(recon.value.restUrl);
      if (!origin.ok) return origin;
      if (!backend && pageIndex === 0) backend = { kind: 'supabase', restUrl: origin.value, anonKey: recon.value.anonKey, source: 'recon', originUrl: site.toString() };
      if (backend?.restUrl === origin.value) {
        tables = [...new Set([...tables, ...recon.value.tables])];
        buckets = [...new Set([...buckets, ...recon.value.buckets])];
        rpcs = [...new Set([...rpcs, ...recon.value.rpcs])];
      }
    } else {
      if (!backend && pageIndex === 0) notes.push(`Supabase discovery unavailable: ${recon.error.detail}`);
      if (recon.error.kind === 'recon-failed') {
        recordStructure(recon.error.structure);
        recordWarnings(recon.error.warnings ?? []);
        recordKeys(recon.error.keys ?? []);
        detectedOrigin ??= recon.error.restUrl ?? null;
      }
      const safeUrl = describeUrl(pageUrl)!.url;
      if (!pages.has(safeUrl) && !recon.ok) pages.set(safeUrl, { url: safeUrl, title: null, status: null, capture: 'unavailable',
        scripts: [], links: [], forms: [], calls: [], limitations: ['This selected page could not be fetched for structure analysis.'] });
    }
  }
  if (options.reaCommand && web.reachable) for (const [pageIndex, pageUrl] of selectedPages.entries()) {
    const command = options.reaCommand;
    const reaCmd = command ? /\.mjs$/i.test(command) ? [process.execPath, command] : [command] : undefined;
    const deep = await reaDeepScan(pageUrl, reaCmd ? { reaCmd } : {});
    if (!deep.ok) {
      incomplete = true; notes.push(`REA discovery incomplete: ${deep.error.detail}`);
      if (deep.error.kind === 'recon-failed') recordStructure(deep.error.structure);
    }
    else {
      const d = deep.value;
      incomplete ||= d.incomplete;
      recordWarnings(d.warnings);
      recordKeys(d.keys);
      detectedOrigin ??= d.supabaseUrl;
      coverageNotes.push(...d.warnings.filter(w => !/service_role|sb_secret_/.test(w)));
      cleanupWarnings.push(...d.cleanupWarnings);
      scripts.push(...d.scriptDetails);
      fingerprints.push(...d.fingerprints);
      routeReferences.push(...d.routes);
      structureLimits.push(...d.structureWarnings);
      const pageKey = describeUrl(pageUrl)!.url;
      const previousPage = pages.get(pageKey);
      const page = d.page ?? previousPage;
      if (page) {
        pages.delete(pageKey);
        pages.set(page.url, { ...page, calls: [...page.calls, ...(d.page ? previousPage?.calls.filter(c => c.evidence === 'code') ?? [] : [])],
          scripts: [...new Set([...page.scripts, ...d.scriptUrls.map(url => describeUrl(url)?.url).filter((url): url is string => !!url)])] });
      }
      deepScan = { scriptsObserved: (deepScan?.scriptsObserved ?? 0) + d.scriptsObserved,
        endpoints: [...new Set([...(deepScan?.endpoints ?? []), ...d.endpoints])], routes: [...new Set([...(deepScan?.routes ?? []), ...d.routes])],
        apiPaths: [...new Set([...(deepScan?.apiPaths ?? []), ...d.apiPaths])], fingerprints: [...new Set(fingerprints)],
        sourceMapsAvailable: (deepScan?.sourceMapsAvailable ?? false) || d.sourceMapsAvailable };
      // Never combine credentials or table names from different projects.
      if (!backend && pageIndex === 0 && d.supabaseUrl && d.anonKey) backend = { kind: 'supabase', restUrl: d.supabaseUrl, anonKey: d.anonKey, source: 'recon', originUrl: site.toString() };
      if (backend && d.supabaseUrl === backend.restUrl) {
        tables = [...new Set([...tables, ...d.tables])];
        buckets = [...new Set([...buckets, ...d.buckets])];
        rpcs = [...new Set([...rpcs, ...d.rpcs])];
      }
      notes.push(`REA observed ${d.scriptsObserved} script(s), analyzed ${d.scriptsAnalyzed}. Unvisited pages and unloaded chunks are outside this capture.`);
    }
  }
  const approvedOrigins=[...new Set([site.origin,new URL(web.finalUrl).origin,...suppliedReads.map(u=>u.origin),...(backend?[backend.restUrl]:[])])];
  if(documents.some(d=>/projectId["']?\s*:\s*["'][a-z0-9-]+["']/.test(d.text) && /\b(?:collection|doc)\(/.test(d.text))) approvedOrigins.push('https://firestore.googleapis.com');
  // Recognized provider URLs referenced by this application are separately scoped connections.
  for (const doc of documents) for (const m of doc.text.matchAll(/https:\/\/[a-z0-9.-]+(?:firebaseio\.com|firebasedatabase\.app)(?:[\/"'\s]|$)/gi)) {
    try { approvedOrigins.push(new URL(m[0].replace(/["'\s]$/,'')).origin); } catch {}
  }
  for (const doc of documents) privateResources.push(...discoverResources(doc.text,doc.url,approvedOrigins));
  for (const url of suppliedReads) { const r=resourceFromUrl(url.href,'owner','Owner supplied read URL',approvedOrigins); if (r) privateResources.push(r); }
  if (options.deep && !options.reaCommand && web.reachable) {
    for (const pageUrl of selectedPages) {
      try {
        scanPhase('Anonymous browser capture');
        if(options.networkBudget?.controller.signal.aborted)break;
        const capture=await captureBrowser(pageUrl,approvedOrigins,options.networkBudget?.controller.signal);
        privateResources.push(...capture.resources);
        // A Supabase call observed only at runtime (dynamic chunk, post-hydration fetch) reveals a
        // backend that static recon never saw. Promote it so its tables are enumerated.
        if (capture.discoveredSupabase && !backend) {
          const { restUrl, anonKey } = capture.discoveredSupabase;
          const origin = normalizeSupabaseOrigin(restUrl);
          if (origin.ok) {
            backend = { kind: 'supabase', restUrl: origin.value, anonKey, source: 'recon', originUrl: site.toString() };
            recordKeys([{ kind: anonKey.startsWith('sb_publishable_') ? 'publishable' : 'anon', value: anonKey }]);
            for (const k of detectKeys(anonKey, origin.value)) detectedKeys.set(k.fingerprint, k);
            detectedOrigin ??= origin.value;
            if (!approvedOrigins.includes(origin.value)) approvedOrigins.push(origin.value);
          }
        }
        const safe=describeUrl(pageUrl)!.url;
        const previous=pages.get(safe);
        pages.set(safe,{...capture.page,calls:[...(previous?.calls ?? []),...capture.page.calls]});
        coverageNotes.push(...capture.notes,
          'Browser capture: '+capture.requests+' brokered GETs, '+capture.bytes+' bytes. Unvisited interactions and blocked protocols remain unknown.');
      } catch (e) { incomplete=true; coverageNotes.push('Browser capture failed: '+(e instanceof Error?e.message.split('\n')[0]:String(e))+'. Static references remain available; no observed network coverage is claimed.'); }
    }
  }
  // Firebase: Hosting serves the full client config at the reserved
  // /__/firebase/init.json. Pull it (if present) so the project, web key and
  // storage bucket are known reliably — it feeds key detection and the GCS
  // derivation below — then check Firestore/RTDB for anonymous reads.
  if (web.reachable && !options.networkBudget?.controller.signal.aborted) {
    const initUrl = new URL('/__/firebase/init.json', web.finalUrl).href;
    try {
      const init = await fetchDocument(initUrl, { timeoutMs: 10_000, maxBytes: 64_000, init: { redirect: 'manual', headers: { accept: 'application/json' } } });
      if (init.ok && init.value.status === 200 && /["']?projectId["']?\s*:/.test(init.value.bodyText)) {
        documents.push({ text: init.value.bodyText, url: initUrl });
        for (const key of detectKeys(init.value.bodyText, '/__/firebase/init.json')) detectedKeys.set(key.fingerprint, key);
      }
    } catch { /* not a Firebase Hosting site, or no reserved config */ }
    const config = parseFirebaseConfig(documents.map(d => d.text).join('\n'));
    if (config.projectId && !options.networkBudget?.controller.signal.aborted) {
      scanPhase('Firebase exposure check');
      const fs = await probeFirestore(config.projectId, config.apiKey, firestoreCollectionCandidates(documents, options.seedCommonTables !== false));
      const rtdb = await probeRtdb(rtdbCandidates(config));
      webFindings.push(...fs.findings, ...rtdb.findings);
      coverageNotes.push(...fs.notes, ...rtdb.notes);
    }
  }
  // Google Cloud Storage: derive candidate buckets from the Firebase config and
  // referenced URLs, then test anonymous object listing (read-only GET, no credentials).
  if (web.reachable && !options.networkBudget?.controller.signal.aborted) {
    const gcsBuckets = deriveGcsBuckets(documents);
    if (gcsBuckets.length) {
      scanPhase('Google Cloud Storage exposure check');
      const gcs = await probeGcsBuckets(gcsBuckets);
      webFindings.push(...gcs.findings);
      coverageNotes.push(...gcs.notes);
    }
  }
  webFindings.push(...credentialFindings([...detectedKeys.values()]));
  webFindings.sort((a, b) => ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 })[a.severity] - ({ critical: 0, high: 1, medium: 2, low: 3, info: 4 })[b.severity]);
  let report: AuditReport;
  if (backend) {
    scanPhase('Supabase count and storage checks');
    const result = await runSupabaseAudit(backend, authorization, {
      discoveredTables: tables, discoveredBuckets: buckets, discoveredRpcs: rpcs,
      ...(options.onlyTables !== undefined ? { onlyTables: options.onlyTables } : {}),
      ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
      ...(options.seedCommonTables !== undefined ? { seedCommonTables: options.seedCommonTables } : {}),
    });
    if (!result.ok) return result;
    report = { ...result.value, startedAt, supabaseChecked: true,
      incomplete: incomplete || result.value.incomplete === true, notes: [...notes, ...result.value.notes], webFindings };
  } else {
    report = { target: web.finalUrl, authorizationBasis: authorization.basis, startedAt,
      finishedAt: new Date().toISOString(), tablesExamined: 0, tablesTotal: 0, findings: [], tableResults: [], securedTables: [],
      supabaseChecked: false, incomplete: true, webFindings, notes: [...notes, 'No verified Supabase public credentials were found. Database access was not checked. Supply the project origin and public key to check it.'] };
  }
  if (deepScan) report = { ...report, deepScan };
  report = { ...report, keys: [...detectedKeys.values()],
    webFindings: [...new Map(webFindings.map(f => [f.id, f])).values()], coverageNotes: [...new Set([...coverageNotes, ...(report.coverageNotes ?? [])])], cleanupWarnings,
    structure: assembleStructure([...pages.values()], scripts, routeReferences, fingerprints, structureLimits),
    supabase: { restUrl: backend?.restUrl ?? detectedOrigin,
      keys: [...keys.values()].map(key => ({ ...key, usedForProbing: key.value === backend?.anonKey })) } };
  if (backend) for (const table of report.tableResults) {
    if (['not-found','not-probed'].includes(table.status)) continue;
    const r=resourceFromUrl(backend.restUrl+'/rest/v1/'+encodeURIComponent(table.table),'code','Supabase count/schema check',approvedOrigins);
    if (r) privateResources.push({...r,headers:{apikey:backend.anonKey,...(!backend.anonKey.startsWith('sb_publishable_')?{authorization:'Bearer '+backend.anonKey}:{})},
      public:{...r.public,name:table.table,columns:table.columns,rowCount:table.rowCount,
        anonymous:table.status==='readable'?'readable':table.status==='no-visible-rows'?'empty':table.status==='denied'?'denied':'unknown'}});
  }
  const unique=new Map<string,PrivateResource>();
  for (const r of privateResources) {
    const key=r.url;
    const old=unique.get(key);
    unique.set(key,old?{...r,public:{...r.public,id:old.public.id,evidence:[...old.public.evidence,...r.public.evidence]}}:r);
  }
  const resources=[...unique.values()].slice(0,100);
  const connections=[...new Map(resources.map(r=>{const c=connectionFor(new URL(r.url),r.public.backend);return [c.id,c] as const;})).values()];
  report={...report,resources:resources.map(r=>r.public),connections,
    coverageNotes:[...(report.coverageNotes ?? []),'Static candidates are not replayed automatically. Generic REST totals and pagination are unknown unless returned by the API. Cross-account tests are optional and have not run in this scan.'],
    notes:report.notes.filter(n=>!n.startsWith('No verified Supabase') && !n.startsWith('Supabase discovery unavailable:'))};
  if(options.networkBudget?.stoppedReason)report={...report,incomplete:true,coverageNotes:[...(report.coverageNotes ?? []),options.networkBudget.stoppedReason]};
  scanPhase('Completed');
  return ok({ report, backend, resources });
}

function selectPages(site: URL, inputs: readonly string[]): Result<string[], AuditError> {
  if (inputs.length > 4) return err({ kind: 'not-supabase', detail: 'Select at most four additional pages (five pages including the main URL).' });
  try {
    const pages = inputs.map(input => {
      if (!input.trim() || input.length > 2048) throw new Error('Invalid page');
      const url = new URL(input.trim(), site.origin);
      if (url.origin !== site.origin || url.username || url.password || url.hash || !['http:', 'https:'].includes(url.protocol)) throw new Error('Page outside scope');
      return url.href;
    });
    return ok([...new Set(pages)]);
  } catch { return err({ kind: 'not-supabase', detail: 'Additional pages must be HTTP(S) paths or URLs on the selected website origin, without credentials or fragments.' }); }
}
