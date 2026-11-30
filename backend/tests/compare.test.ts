import { createServer } from 'node:http';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import { close, listen } from './fixture-server.js';
import { RequestBudget } from '../src/server/budget.js';
import { ResourceSession } from '../src/server/resources.js';
import { resourceFromUrl } from '../src/providers/resources.js';
import { ScanBudget, withScanBudget } from '../src/net/scan-budget.js';
import { fetchDocument } from '../src/net/fetch.js';
import { createAuditServer } from '../src/server/server.js';
import { LocalTokenAuthenticator } from '../src/server/auth.js';

const token = 'b'.repeat(64);
const apiServer = () => createAuditServer({ auth: new LocalTokenAuthenticator(token), allowedOrigins: [], loopbackOnly: true });

let origin:string;
const hits:{path:string;identity:string|undefined}[]=[];
const server=createServer((req,res)=>{
  const url=new URL(req.url!,origin);const identity=req.headers.authorization;hits.push({path:req.url!,identity});res.setHeader('content-type','application/json');
  if(url.pathname==='/'){res.setHeader('content-type','text/html');res.end('<script>fetch("/api/safe/A"); fetch("/api/safe/B");</script>');return;}
  if(url.pathname==='/slow'){setTimeout(()=>res.end('{}'),5000);return;}
  const id=url.pathname.split('/').at(-1)!;
  if(url.pathname.includes('/invalid/')){res.end('{"id":"wrong-record"}');return;}
  if(url.pathname.includes('/isolated/') && identity!=='Bearer fixture-owner-'+id){res.writeHead(403);res.end('{"error":"denied"}');return;}
  if(!url.pathname.startsWith('/api/')){res.writeHead(404);res.end('{}');return;}
  res.end(JSON.stringify({id,tenant_id:'tenant-'+id,email:'fixture@example.invalid',medical_diagnosis:'synthetic value never saved in evidence'}));
});
beforeAll(async()=>{origin=await listen(server);});afterAll(()=>close(server));
const r=(path:string)=>resourceFromUrl(origin+path,'owner','Owned fixture',[origin])!;
function session(mode:string,budget=new RequestBudget()) {const a=r('/api/'+mode+'/A'),b=r('/api/'+mode+'/B');return {s:new ResourceSession([a,b],budget),a,b};}
function input(a:string,b:string){return {resourceA:a,resourceB:b,tokenA:'fixture-owner-A',tokenB:'fixture-owner-B',markerField:'id',markerA:'A',markerB:'B',boundary:'user',expectedPrivate:true};}

describe('known vulnerable and isolated two-account fixtures',()=>{
  it('demonstrates cross-user and anonymous private reads after verifying owners',async()=>{
    const {s,a,b}=session('vulnerable');const result=await s.compare(input(a.public.id,b.public.id));const data=result.payload as any;
    expect(data.outcome).toBe('boundary-failed');expect(data.calls).toHaveLength(6);expect(data.findings).toHaveLength(4);
    expect(data.calls.slice(0,2).map((c:any)=>c.identity)).toEqual(['A','B']);
    expect(JSON.stringify(data)).not.toContain('fixture-owner-');expect(JSON.stringify(data)).not.toContain('fixture@example.invalid');
    expect(JSON.stringify(data)).not.toContain('synthetic value');
  });
  it('passes a correctly isolated implementation for only the supplied cases',async()=>{
    const {s,a,b}=session('isolated');const result=await s.compare(input(a.public.id,b.public.id));const data=result.payload as any;
    expect(data.outcome).toBe('no-failure-observed');expect(data.findings).toEqual([]);expect(data.calls.map((c:any)=>c.status)).toEqual([200,200,403,403,403,403]);
  });
  it('demonstrates a cross-tenant read with known distinct tenant markers',async()=>{
    const {s,a,b}=session('vulnerable');const result=await s.compare({...input(a.public.id,b.public.id),boundary:'tenant',markerField:'tenant_id',markerA:'tenant-A',markerB:'tenant-B'});
    expect((result.payload as any).findings.some((f:any)=>f.title==='Cross-tenant read observed')).toBe(true);
  });
  it('does not pass an invalid owner baseline or an exhausted budget',async()=>{
    const invalid=session('invalid');const bad=await invalid.s.compare(input(invalid.a.public.id,invalid.b.public.id));expect((bad.payload as any).outcome).toBe('inconclusive');expect((bad.payload as any).calls).toHaveLength(1);
    const bounded=session('isolated',new RequestBudget(2));const result=await bounded.s.compare(input(bounded.a.public.id,bounded.b.public.id));expect((result.payload as any).outcome).toBe('inconclusive');expect((result.payload as any).calls.at(-1).outcome).toBe('budget-exhausted');
  });
  it('requires distinct credentials, private intent and same backend scope before requests',async()=>{
    const {s,a,b}=session('isolated');const before=hits.length;
    for(const extra of [{tokenA:'fixture-owner-B'},{expectedPrivate:false},{markerA:'B'},{tokenA:'bad\r\nheader'},{resourceB:a.public.id},{markerField:'nested.id'}])expect((await s.compare({...input(a.public.id,b.public.id),...extra})).status).toBe(400);
    expect(hits.length).toBe(before);
  });
  it('cancels repeated reads and preserves completed request evidence',async()=>{
    const {s,a}=session('vulnerable');const pending=s.action({resourceId:a.public.id,action:'repeat',limit:1,attempts:10});
    while(!s.progress.completed)await new Promise(r=>setTimeout(r,10));s.cancel();const result=await pending;
    expect((result.payload as any).outcome).toBe('cancelled');expect((result.payload as any).calls[0].status).toBe(200);expect(s.budget.snapshot().remaining).toBe(19);
  });
});

describe('scan budgets and dashboard binding',()=>{
  it('caps scan requests and bytes separately from target responses',async()=>{
    const budget=new ScanBudget({requests:1,bytes:5000,deadlineMs:5000});
    await withScanBudget(budget,async()=>{expect((await fetchDocument(origin+'/api/safe/A')).ok).toBe(true);expect((await fetchDocument(origin+'/api/safe/B')).ok).toBe(false);});
    expect(budget.snapshot().stoppedReason).toContain('request budget');
    const bytes=new ScanBudget({requests:5,bytes:10,deadlineMs:5000});expect((await withScanBudget(bytes,()=>fetchDocument(origin+'/api/safe/A'))).ok).toBe(false);expect(bytes.stoppedReason).toContain('byte budget');
  });
  it('aborts an in-flight request when the scan deadline expires',async()=>{
    const budget=new ScanBudget({requests:5,bytes:5000,deadlineMs:50});const start=Date.now();
    const result=await withScanBudget(budget,()=>fetchDocument(origin+'/slow'));expect(result.ok).toBe(false);expect(Date.now()-start).toBeLessThan(1000);expect(budget.stoppedReason).toContain('deadline');
  });
  it('binds resource actions and comparisons to the current scan/session/origin',async()=>{
    const dashboard=apiServer();const url=await listen(dashboard);
    try {
      const post=(path:string,body:unknown,headers:Record<string,string>={})=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token,...headers},body:JSON.stringify(body)});
      const scan=await(await post('/api/audit',{url:origin,seedCommonTables:false})).json();const [a,b]=scan.report.resources;
      expect(a).toBeDefined();
      expect((await post('/api/resource-action',{scanId:'stale',resourceId:a.id,action:'read'})).status).toBe(409);
      expect((await post('/api/compare',{scanId:scan.scanId,...input(a.id,b.id)},{Origin:'https://attacker.invalid'})).status).toBe(403);
      expect((await post('/api/compare',{scanId:scan.scanId,...input(a.id,b.id)},{authorization:''})).status).toBe(401);
      const comparison=await(await post('/api/compare',{scanId:scan.scanId,...input(a.id,b.id)})).json();expect(comparison.outcome).toBe('boundary-failed');
      await post('/api/audit',{url:origin,seedCommonTables:false});expect((await post('/api/compare',{scanId:scan.scanId,...input(a.id,b.id)})).status).toBe(409);
    } finally {await close(dashboard);}
  });
  it('preserves commas in owner-supplied query values instead of splitting a read specification',async()=>{
    const dashboard=apiServer();const url=await listen(dashboard);
    try {
      const post=(path:string,body:unknown)=>fetch(url+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify(body)});
      const scan=await(await post('/api/audit',{url:origin,seedCommonTables:false,apiReads:origin+'/api/isolated/A?select=id,tenant_id'})).json();
      const selected=scan.report.resources.find((r:any)=>r.evidence.some((e:any)=>e.source==='owner'));
      expect(selected).toBeDefined();
      await post('/api/resource-action',{scanId:scan.scanId,resourceId:selected.id,action:'read',limit:5});
      expect(hits.at(-1)?.path).toContain('select=id,tenant_id');
      expect(JSON.stringify(selected)).not.toContain('id,tenant_id');
    } finally {await close(dashboard);}
  });
});
