import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { listen, close } from './fixture-server.js';
import { readResource, resourceFromUrl, discoverResources } from '../src/providers/resources.js';
import { RequestBudget } from '../src/server/budget.js';
import { ResourceSession } from '../src/server/resources.js';
import { isPublicAddress, isDataReadUrl } from '../src/net/scope.js';
import type { PrivateResource } from '../src/domain/resource.js';

let origin:string;
const requests:string[]=[];
const server=createServer((req,res)=>{
  const url=new URL(req.url!,origin);requests.push(req.url!);
  res.setHeader('content-type','application/json');
  if(url.pathname.endsWith('/denied')){res.writeHead(403);res.end('{"error":"denied"}');return;}
  if(url.pathname.endsWith('/blocked')){res.setHeader('retry-after','12');res.writeHead(429);res.end('{}');return;}
  if(url.pathname.endsWith('/malformed')){res.end('{invalid');return;}
  if(url.pathname.endsWith('/error')){res.end('{"error":"failed"}');return;}
  if(url.pathname.endsWith('/envelope')){res.end('{"data":{"id":"private-record","email":"patient@example.org","medical_diagnosis":"fixture condition"}}');return;}
  if(url.pathname.endsWith('/oversized')){res.end(JSON.stringify({value:'x'.repeat(600_000)}));return;}
  if(url.pathname.endsWith('/redirect')){res.setHeader('location','http://169.254.169.254/latest/meta-data/');res.writeHead(302);res.end('{}');return;}
  if(url.pathname.endsWith('/empty') && !url.pathname.includes('/documents/')){res.end('[]');return;}
  if(url.pathname.endsWith('/cursor')){res.end(JSON.stringify({data:[{id:url.searchParams.get('cursor')??'one'}],next:url.searchParams.has('cursor')?null:'/api/cursor?cursor=private-value'}));return;}
  if(url.pathname.endsWith('/unsafe-next')){res.end('{"items":[{"id":1}],"next":"http://169.254.169.254/latest/meta-data"}');return;}
  if(url.pathname.startsWith('/rtdb/')){res.end(url.pathname.endsWith('/empty.json')?'null':url.pathname.endsWith('/record.json')?JSON.stringify({id:'A',email:'patient@example.org',medical_diagnosis:'owned fixture condition'}):JSON.stringify({a:{name:'University',location:'Istanbul',avg_salary:83000}}));return;}
  if(url.pathname.includes('/documents/')) {
    res.end(url.pathname.endsWith('/empty')?'{}':JSON.stringify({documents:[{name:'projects/fixture/databases/(default)/documents/catalog/a',fields:{name:{stringValue:'University'},avg_salary:{integerValue:'83000'}}}],...(!url.searchParams.has('pageToken')?{nextPageToken:'private-token'}:{})}));return;
  }
  if(url.pathname.startsWith('/rest/v1/')){res.setHeader('content-range','0-0/1');res.end('[{"name":"University","location":"Istanbul","avg_salary":83000}]');return;}
  if(url.pathname.endsWith('/private')){res.end('[{"email":"patient@example.org","medical_diagnosis":"private medical record"}]');return;}
  res.end('[{"name":"University","location":"Istanbul","avg_salary":83000}]');
});
beforeAll(async()=>{origin=await listen(server);});afterAll(()=>close(server));
const resource=(path:string)=>resourceFromUrl(origin+path,'owner','Owned fixture',[origin])!;
const read=(path:string)=>readResource(resource(path),new RequestBudget(),{limit:5});

describe('protocol fixtures and false-positive release gates',()=>{
  it.each(['/api/catalog','/rest/v1/catalog','/rtdb/catalog.json','/v1/projects/fixture/databases/(default)/documents/catalog'])('reads public %s without a vulnerability finding',async path=>{
    const result=await read(path);expect(result.outcome).toBe('readable');expect(result.rows).toHaveLength(1);expect(result.findings).toEqual([]);
  });
  it.each(['/api/empty','/rest/v1/empty','/rtdb/empty.json','/v1/projects/fixture/databases/(default)/documents/empty'])('distinguishes empty %s',async path=>{expect((await read(path)).outcome).toBe('empty');});
  it.each(['denied','blocked','malformed','error'])('preserves target %s separately across adapters',async suffix=>{
    for(const kind of ['rest','supabase','firebase-rtdb','firestore'] as const){
      const path=kind==='firestore'?'/v1/projects/fixture/databases/(default)/documents/'+suffix:'/api/'+suffix;
      const r={...resource(path),public:{...resource(path).public,backend:kind}};
      const result=await readResource(r,new RequestBudget(),{limit:5});
      expect(result.outcome).toBe(suffix==='denied'?'denied':suffix==='blocked'?'rate-limited':'unknown');
      if(suffix==='blocked')expect(result.retryAfter).toBe('12');
    }
  });
  it('finds private content and keeps sample values out of finding evidence',async()=>{const r=await read('/api/private');expect(r.findings[0]?.category).toBe('data-exposure');expect(JSON.stringify(r.findings)).not.toContain('patient@example.org');});
  it('inspects an object record inside a common data envelope',async()=>{const result=await read('/api/envelope');expect(result.rows[0]?.['id']).toBe('private-record');expect(result.findings[0]?.category).toBe('data-exposure');});
  it('preserves RTDB single-record fields for sample and identity comparison',async()=>{
    const result=await read('/rtdb/record.json');expect(result.rows[0]?.['id']).toBe('A');expect(result.findings[0]?.category).toBe('data-exposure');
  });
  it('retains RTDB query ordering/filters and scopes an ephemeral Firebase ID token',async()=>{
    const selected=resource('/rtdb/record.json?orderBy=%22user_id%22&equalTo=%22A%22&limitToFirst=2');
    const result=await readResource(selected,new RequestBudget(),{limit:5,identityHeaders:{authorization:'Bearer fixture-owner-A'}});
    const requested=new URL(requests.at(-1)!,origin);expect(requested.searchParams.get('orderBy')).toBe('"user_id"');expect(requested.searchParams.get('equalTo')).toBe('"A"');expect(requested.searchParams.get('limitToFirst')).toBe('2');expect(requested.searchParams.get('auth')).toBe('fixture-owner-A');
    expect(JSON.stringify(result)).not.toContain('fixture-owner-A');expect(JSON.stringify(selected.public)).not.toContain('fixture-owner-A');
  });
  it('retains exact queries privately and never reconstructs from display evidence',async()=>{
    const r=discoverResources("fetch('/api/cursor?cursor=first-private')",origin+'/',[origin])[0]!;
    expect(JSON.stringify(r.public)).not.toContain('first-private');
    await readResource(r,new RequestBudget(),{limit:5});expect(requests.at(-1)).toContain('cursor=first-private');
  });
  it('offers only scan/resource-bound opaque resume tokens',async()=>{
    const r=resource('/api/cursor'), other=resource('/api/catalog');const session=new ResourceSession([r,other],new RequestBudget());
    const first=await session.action({resourceId:r.public.id,action:'read',limit:5});const token=(first.payload as any).next;
    expect(token).toMatch(/^[0-9a-f]{32}$/);expect(JSON.stringify(first.payload)).not.toContain('private-value');
    expect((await session.action({resourceId:other.public.id,action:'read',continuation:token})).status).toBe(409);
    const next=await session.action({resourceId:r.public.id,action:'read',limit:5,continuation:token});expect((next.payload as any).rows).toEqual([{id:'private-value'}]);
  });
  it('does not invent REST limits, totals or pagination',async()=>{const r=await readResource(resource('/api/catalog'),new RequestBudget(),{limit:1});expect(r.total).toBeNull();expect(r.next).toBeNull();});
  it('does not follow redirects or next links to metadata',async()=>{expect((await read('/api/redirect')).outcome).toBe('unknown');expect((await read('/api/unsafe-next')).next).toBeNull();});
  it('rejects oversized responses and keeps local budget exhaustion separate',async()=>{
    expect((await read('/api/oversized')).outcome).toBe('unknown');
    const b=new RequestBudget(1);await readResource(resource('/api/catalog'),b,{limit:5});const before=requests.length;
    expect((await readResource(resource('/api/catalog'),b,{limit:5})).outcome).toBe('budget-exhausted');expect(requests.length).toBe(before);
  });
  it('stops repeated reads immediately at a target block',async()=>{
    const r=resource('/api/blocked');const session=new ResourceSession([r],new RequestBudget());const before=requests.length;
    const result=await session.action({resourceId:r.public.id,action:'repeat',limit:1,attempts:5});expect((result.payload as any).outcome).toBe('rate-limited');expect(requests.length-before).toBe(1);
  });
});
describe('scope guards',()=>{
  it.each(['127.0.0.1','10.0.0.1','172.16.0.1','192.168.0.1','169.254.169.254','100.64.0.1','::1','::ffff:127.0.0.1','fe80::1','fd00::1','2001:db8::1'])('rejects %s',address=>expect(isPublicAddress(address)).toBe(false));
  it.each(['8.8.8.8','1.1.1.1','2606:4700:4700::1111'])('accepts global %s',address=>expect(isPublicAddress(address)).toBe(true));
  it.each(['/api/delete','/api/logout','/api/rpc/run','/api/data?action=delete','/api/data?access_token=secret'])('excludes action/secret URL %s',p=>expect(isDataReadUrl('https://example.org'+p)).toBe(false));
  it('does not allow RTDB root downloads or a Firestore project-only guess',()=>{
    expect(resourceFromUrl('https://fixture.firebaseio.com/.json','owner','fixture',['https://fixture.firebaseio.com'])).toBeNull();
    expect(resourceFromUrl('https://firestore.googleapis.com/v1/projects/fixture','owner','fixture',['https://firestore.googleapis.com'])).toBeNull();
  });
});
