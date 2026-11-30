import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { captureBrowser } from './browser.js';

/** Executed inside the Docker image at build time as the runtime user. No external targets. */
export async function browserSmoke() {
  const seen:string[]=[];
  const server=createServer((req,res)=>{
    seen.push(req.method+' '+req.url);
    if(req.url?.startsWith('/api/catalog') || req.url?.startsWith('/api/late') || req.url?.startsWith('/rest/v1/')){res.setHeader('content-type','application/json');res.end('[{"name":"Owned public fixture","avg_salary":83000}]');}
    else {res.setHeader('content-type','text/html');res.end('<script>fetch("/api/catalog?category=public");fetch("/api/delete");fetch("/api/write",{method:"POST"});fetch("/rest/v1/items?select=public",{headers:{apikey:"sb_publishable_smoketestkey000000"}});setTimeout(function(){fetch("/api/late?category=public")},3500)</script>');}
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const address=server.address();if(!address || typeof address==='string')throw new Error('Fixture failed');
  const origin='http://127.0.0.1:'+address.port;
  try {
    const result=await captureBrowser(origin+'/',[origin]);
    if(!result.resources.some(r=>r.url.endsWith('/api/catalog?category=public') && r.public.evidence[0]?.source==='network'))throw new Error('Browser missed dynamic JSON request');
    if(!result.resources.some(r=>r.url.endsWith('/api/late?category=public') && r.public.evidence[0]?.source==='network'))throw new Error('Browser missed a post-hydration (delayed) request');
    if(seen.some(r=>r.startsWith('POST') || r.includes('/api/delete')))throw new Error('Browser scope failed');
    if(result.discoveredSupabase?.anonKey!=='sb_publishable_smoketestkey000000')throw new Error('Browser missed a runtime Supabase credential');
    console.log('Docker browser smoke passed: immediate, post-hydration and runtime-Supabase requests observed; writes/action routes blocked.');
  } finally {server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await browserSmoke();
