import { randomBytes } from 'node:crypto';
import type { PrivateResource, ReadResult } from '../domain/resource.js';
import { readResource } from '../providers/resources.js';
import { RequestBudget } from './budget.js';
import { compareAccounts } from './compare.js';

export class ResourceSession {
  readonly id=randomBytes(16).toString('hex');
  readonly resources: Map<string,PrivateResource>;
  private continuations=new Map<string,{resourceId:string;url:string}>();
  controller:AbortController|null=null;
  progress={completed:0,planned:0,bytes:0,phase:'Idle'};
  constructor(resources:readonly PrivateResource[],readonly budget:RequestBudget) { this.resources=new Map(resources.map(r=>[r.public.id,r])); }
  snapshot() {return {running:!!this.controller,...this.progress,budget:this.budget.snapshot()};}
  cancel() {this.controller?.abort();}

  async compare(body:Record<string,unknown>) {
    const a=typeof body['resourceA']==='string'?this.resources.get(body['resourceA']):null;
    const b=typeof body['resourceB']==='string'?this.resources.get(body['resourceB']):null;
    if(!a||!b||a.url===b.url||a.public.connectionId!==b.public.connectionId)return {status:400,payload:{ok:false,error:'Choose two different known record reads from the same backend connection.'}};
    const strings=['tokenA','tokenB','markerField','markerA','markerB'];
    if(strings.some(k=>typeof body[k]!=='string'||!String(body[k]).trim()||String(body[k]).length>8192||/[\r\n]/.test(String(body[k]))) ||
      body['tokenA']===body['tokenB'] || body['markerA']===body['markerB'] || body['expectedPrivate']!==true ||
      !['user','tenant'].includes(String(body['boundary'])) || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(String(body['markerField'])))return {status:400,payload:{ok:false,error:'Provide distinct account tokens and record markers, a top-level marker field, a user/tenant boundary, and confirm both records should be private.'}};
    if(this.controller)return {status:409,payload:{ok:false,error:'Another action is running.'}};
    this.controller=new AbortController();this.progress={completed:0,planned:6,bytes:0,phase:'Comparing owner and cross-account reads'};
    try {
      const result=await compareAccounts({a,b,tokenA:String(body['tokenA']),tokenB:String(body['tokenB']),markerField:String(body['markerField']),
        markerA:String(body['markerA']),markerB:String(body['markerB']),boundary:body['boundary'] as 'user'|'tenant'},this.budget,this.controller.signal,
        (completed,bytes)=>{this.progress.completed=completed;this.progress.bytes=bytes;});
      return {status:200,payload:{ok:true,...result,budget:this.budget.snapshot()}};
    } finally {this.controller=null;this.progress.phase='Finished';}
  }

  async action(body:Record<string,unknown>) {
    const resource=typeof body['resourceId']==='string'?this.resources.get(body['resourceId']):null;
    if (!resource) return {status:409,payload:{ok:false,error:'Choose a resource from the current scan.'}};
    const repeat=body['action']==='repeat';
    const limit=body['limit'] ?? 5;
    const attempts=repeat?body['attempts']:1;
    if (!['read','repeat'].includes(String(body['action'])) || typeof limit!=='number' || !Number.isSafeInteger(limit) || limit<1 || limit>1000 ||
      typeof attempts!=='number' || !Number.isSafeInteger(attempts) || attempts<1 || attempts>10 || repeat && attempts<2 ||
      ['url','headers','anonKey','restUrl'].some(k=>body[k]!==undefined)) return {status:400,payload:{ok:false,error:'Use read (1–1000 rows) or repeat (2–10 attempts) on a scan resource. Request URLs and headers are private.'}};
    const token=body['continuation'];
    const continuation=typeof token==='string'?this.continuations.get(token):undefined;
    if (token!==undefined && (!continuation || continuation.resourceId!==resource.public.id || repeat)) return {status:409,payload:{ok:false,error:'Resume token does not belong to this resource and scan.'}};
    if (this.controller) return {status:409,payload:{ok:false,error:'Another resource action is running.'}};
    this.controller=new AbortController();
    this.progress={completed:0,planned:attempts,bytes:0,phase:repeat?'Repeated reads':'Fetching sample'};
    const started=Date.now();
    const calls:Omit<ReadResult,'rows'|'columns'|'findings'|'keys'|'next'>[]=[];
    let last:ReadResult|null=null;
    try {
      for(let i=0;i<attempts;i++) {
        if (i) await new Promise<void>(resolve=>{
          const timer=setTimeout(done,500); const signal=this.controller!.signal;
          function done(){clearTimeout(timer);signal.removeEventListener('abort',done);resolve();}
          if(signal.aborted) done(); else signal.addEventListener('abort',done,{once:true});
        });
        if (Date.now()-started>15_000 || this.progress.bytes>=512_000) break;
        last=await readResource(resource,this.budget,{limit:repeat?1:limit,signal:this.controller.signal,
          timeoutMs:Math.min(10_000,15_000-(Date.now()-started)),maxBytes:512_000-this.progress.bytes,
          ...(continuation?{continuation:continuation.url}:{})});
        this.progress.completed++;
        this.progress.bytes+=last.bytes;
        const {rows,columns,findings,keys,next,...call}=last;
        calls.push(call);
        if (!['readable','empty'].includes(last.outcome)) break;
      }
      if (!last) return {status:200,payload:{ok:true,outcome:'cancelled',detail:'Stopped before a complete request.',rows:[],columns:[],calls,next:null,budget:this.budget.snapshot()}};
      let nextToken:string|null=null;
      if (!repeat && last.next && !this.controller.signal.aborted) {
        if (this.continuations.size>=100) this.continuations.delete(this.continuations.keys().next().value!);
        nextToken=randomBytes(16).toString('hex'); this.continuations.set(nextToken,{resourceId:resource.public.id,url:last.next});
      }
      if (!repeat && continuation && !['readable','empty'].includes(last.outcome)) nextToken=String(token);
      const anonymous=last.outcome==='readable'?'readable':last.outcome==='empty'?'empty':last.outcome==='denied'?'denied':last.outcome==='rate-limited'?'rate-limited':'unknown';
      const updated={...resource,public:{...resource.public,anonymous,columns:last.columns,
        evidence:[...resource.public.evidence,{source:'network' as const,location:'Explicit dashboard action',request:'GET '+resource.public.name,status:last.status}].slice(-20)}} as PrivateResource;
      this.resources.set(resource.public.id,updated);
      return {status:200,payload:{ok:true,...last,...(this.controller.signal.aborted?{outcome:'cancelled',detail:'Cancelled; completed request evidence is retained.'}:{}),rows:repeat?[]:last.rows,columns:repeat?[]:last.columns,
        findings:repeat?[]:last.findings,keys:repeat?[]:last.keys,next:nextToken,calls,resource:updated.public,
        completed:this.progress.completed,planned:attempts,partial:this.progress.completed<attempts,
        bytes:this.progress.bytes,durationMs:Date.now()-started,
        detail:this.controller.signal.aborted?'Cancelled. Completed request evidence is retained.':repeat && ['readable','empty'].includes(last.outcome)?'No block observed in '+calls.length+' bounded reads. This does not prove unlimited reads. Row contents discarded.':last.detail,
        budget:this.budget.snapshot()}};
    } finally {this.controller=null;this.progress.phase='Finished';}
  }
}
