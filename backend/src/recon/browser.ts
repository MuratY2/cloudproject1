import { chromium } from 'playwright';
import type { PrivateResource } from '../domain/resource.js';
import type { PageStructure, SiteCall } from '../domain/structure.js';
import { fetchDocument } from '../net/fetch.js';
import { displayUrl, isDataReadUrl } from '../net/scope.js';
import { resourceFromUrl } from '../providers/resources.js';
import { validateAnonymousKey } from '../providers/supabase/target.js';

export const BROWSER_LIMITS = { requests: 60, bytes: 8_000_000, responseBytes: 1_000_000, deadlineMs: 30_000, settleMs: 5_000 } as const;

/** Recognized backend-as-a-service origins: the tool's own domain, so their runtime calls are
 * brokered even when static code never named them. Everything else stays scope-gated. */
const BAAS_ORIGIN = /(?:^|\.)supabase\.(?:co|in)$|(?:^|\.)firebaseio\.com$|(?:^|\.)firebasedatabase\.app$|^firestore\.googleapis\.com$/i;
const isBaasOrigin = (u: URL) => BAAS_ORIGIN.test(u.hostname);

/** Fresh context, no imported cookies/passwords. All traffic is brokered through the guarded HTTP client. */
export async function captureBrowser(url: string, approvedOrigins: readonly string[], signal?: AbortSignal) {
  // A pinned executable (BAAS_BROWSER_EXECUTABLE) wins; otherwise Playwright resolves the
  // browser it installed. Launch failures surface to the caller instead of being swallowed.
  const executablePath = process.env['BAAS_BROWSER_EXECUTABLE'];
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}),
    args: ['--disable-dev-shm-usage','--disable-background-networking','--disable-extensions','--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp','--disable-features=WebTransport','--proxy-bypass-list=<-loopback>'] });
  const controller = new AbortController();
  const combined = signal ? AbortSignal.any([signal,controller.signal]) : controller.signal;
  const resources: PrivateResource[] = [];
  const calls: SiteCall[] = [];
  const notes: string[] = [];
  let discoveredSupabase: { restUrl: string; anonKey: string } | null = null;
  let requests=0, bytes=0, reservedBytes=0;
  const timer = setTimeout(()=>controller.abort(),BROWSER_LIMITS.deadlineMs);
  const onAbort = () => { void browser.close(); };
  combined.addEventListener('abort',onAbort,{ once:true });
  try {
    // Any transport not intercepted by routing fails closed at an unused local proxy.
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false,proxy:{server:'http://127.0.0.1:9'} });
    await context.routeWebSocket('**/*', route => route.close());
    await context.route('**/*',async route=>{
      const req=route.request();
      let reservation=0;
      try {
        const target=new URL(req.url());
        if (combined.aborted || requests>=BROWSER_LIMITS.requests || bytes+reservedBytes>=BROWSER_LIMITS.bytes || req.method()!=='GET' ||
          !(approvedOrigins.includes(target.origin) || isBaasOrigin(target)) || !isDataReadUrl(target.href) || ['image','font','media'].includes(req.resourceType())) {
          if (requests>=BROWSER_LIMITS.requests || bytes>=BROWSER_LIMITS.bytes) notes.push('Browser request/byte budget reached; capture is partial.');
          await route.abort(); return;
        }
        requests++;
        reservation=Math.min(BROWSER_LIMITS.responseBytes,BROWSER_LIMITS.bytes-bytes-reservedBytes);
        reservedBytes+=reservation;
        const headers: Record<string,string>={accept:req.headers()['accept'] ?? '*/*'};
        // Recognized public Supabase configuration may be replayed only on its approved origin.
        const apiKey=req.headers()['apikey'];
        const validKey = apiKey ? validateAnonymousKey(apiKey) : null;
        if (apiKey && target.pathname.startsWith('/rest/v1/') && validKey?.ok) {
          headers['apikey']=apiKey;
          if (!apiKey.startsWith('sb_publishable_')) headers['authorization']='Bearer '+apiKey;
          // A runtime Supabase REST call reveals the project origin and its public key even when
          // neither appeared in static code. Record the first so its tables can be enumerated.
          discoveredSupabase ??= { restUrl: target.origin, anonKey: validKey.value };
        }
        const result=await fetchDocument(target.href,{ timeoutMs:8000,maxBytes:reservation,
          signal:combined,init:{redirect:'manual',headers} });
        if (!result.ok) { notes.push('A browser resource could not be fetched within the capture bounds.'); await route.abort(); return; }
        bytes+=Buffer.byteLength(result.value.bodyText);
        const ct=result.value.headers.get('content-type') ?? '';
        if (['fetch','xhr'].includes(req.resourceType())) {
          const privateResource=resourceFromUrl(target.href,'network',displayUrl(url),isBaasOrigin(target)?[...approvedOrigins,target.origin]:approvedOrigins,result.value.status);
          if (privateResource) {
            const isJson=/\bjson\b/i.test(ct);
            let usable=false; try { const v:unknown=JSON.parse(result.value.bodyText); usable=isJson && (Array.isArray(v) || !!v && typeof v==='object') && !(v && !Array.isArray(v) && typeof v==='object' && ('error' in v || 'errors' in v)); } catch {}
            resources.push({...privateResource,headers,
              public:{...privateResource.public,anonymous:result.value.status===429?'rate-limited':[401,403].includes(result.value.status)?'denied':usable && result.value.status>=200 && result.value.status<300?'readable':'unknown'} });
          }
          calls.push({kind:'http',target:displayUrl(target.href),method:'GET',status:result.value.status,evidence:'network',producer:'browser',
            source:null,line:null,queryParameters:[...target.searchParams.keys()],mechanism:'Fresh anonymous browser request, brokered within scope',purpose:'api',pageUrl:displayUrl(url)});
        }
        const outHeaders:Record<string,string>={};
        for (const name of ['content-type','location','access-control-allow-origin','access-control-allow-headers','access-control-allow-methods','content-security-policy']) {
          const v=result.value.headers.get(name); if (v) outHeaders[name]=v;
        }
        await route.fulfill({status:result.value.status,headers:outHeaders,body:result.value.bodyText});
      } catch { await route.abort().catch(()=>{}); }
      finally {reservedBytes-=reservation;}
    });
    const page=await context.newPage();
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:15_000});
    // networkidle fires as soon as a fast SPA goes quiet — usually BEFORE hydration triggers its
    // data fetches — so wait a fixed settle window first, then drain any requests still in flight.
    await page.waitForTimeout(BROWSER_LIMITS.settleMs).catch(()=>{});
    await page.waitForLoadState('networkidle',{timeout:4000}).catch(()=>{ notes.push('Network did not fully settle; capture may be partial.'); });
    const structure:PageStructure={url:displayUrl(url),title:await page.title(),status:200,capture:'browser',scripts:[],links:[],forms:[],calls,
      limitations:['Fresh anonymous page load only. No clicks, POST requests, WebSockets, service workers, unrelated origins or imported sessions.',...new Set(notes)]};
    // discoveredSupabase is assigned inside the route callback, which TS control-flow cannot
    // track, so it narrows the outer binding to null; restore the real type for callers.
    return {resources,page:structure,requests,bytes,notes:[...new Set(notes)],
      discoveredSupabase: discoveredSupabase as { restUrl: string; anonKey: string } | null};
  } finally { clearTimeout(timer); combined.removeEventListener('abort',onAbort); await browser.close(); }
}
