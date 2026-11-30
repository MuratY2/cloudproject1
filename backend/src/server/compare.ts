import type { PrivateResource, ReadResult } from '../domain/resource.js';
import type { WebFinding } from '../domain/finding.js';
import { fingerprint } from '../domain/exposure.js';
import { readResource } from '../providers/resources.js';
import type { RequestBudget } from './budget.js';

export interface ComparisonInput {
  readonly a:PrivateResource;readonly b:PrivateResource;
  readonly tokenA:string;readonly tokenB:string;
  readonly markerField:string;readonly markerA:string;readonly markerB:string;
  readonly boundary:'user'|'tenant';
}

/** Owner-provided identities are ephemeral and are never copied into evidence or saved in the scan. */
export async function compareAccounts(input:ComparisonInput,budget:RequestBudget,signal:AbortSignal,
  progress:(completed:number,bytes:number)=>void) {
  const calls:{identity:string;resource:string;outcome:string;status:number|null;matchedPrivateMarker:boolean;bytes:number;durationMs:number;retryAfter:string|null}[]=[];
  const findings:WebFinding[]=[];
  let bytes=0;
  const started=Date.now();
  const matched=(r:ReadResult,marker:string)=>r.rows.some(row=>{
    const v=row[input.markerField];return (typeof v==='string'||typeof v==='number') && String(v)===marker;
  });
  const read=async(resource:PrivateResource,identity:'A'|'B'|'anonymous',marker:string)=>{
    if(bytes>=1_000_000 || Date.now()-started>=25_000)return null;
    const token=identity==='A'?input.tokenA:identity==='B'?input.tokenB:null;
    const result=await readResource(resource,budget,{limit:25,signal,timeoutMs:Math.min(8000,25_000-(Date.now()-started)),maxBytes:Math.min(256_000,1_000_000-bytes),
      // Passing {} still disables anonymous sample analysis; private record values never enter findings.
      identityHeaders:token?{authorization:'Bearer '+token}:{} });
    bytes+=result.bytes;
    const match=matched(result,marker);
    calls.push({identity,resource:resource.public.id,outcome:result.outcome,status:result.status,matchedPrivateMarker:match,bytes:result.bytes,durationMs:result.durationMs,retryAfter:result.retryAfter});
    progress(calls.length,bytes);
    return {outcome:result.outcome,match};
  };
  const inconclusive=(detail:string)=>({outcome:'inconclusive',detail,calls,findings,bytes,durationMs:Date.now()-started});
  const ownA=await read(input.a,'A',input.markerA);
  if(!ownA?.match)return inconclusive('Account A did not return its expected record marker. No boundary conclusion can be made.');
  const ownB=await read(input.b,'B',input.markerB);
  if(!ownB?.match)return inconclusive('Account B did not return its expected record marker. No boundary conclusion can be made.');
  for(const [resource,identity,marker,owner] of [
    [input.a,'anonymous',input.markerA,'A'],[input.b,'anonymous',input.markerB,'B'],
    [input.a,'B',input.markerA,'A'],[input.b,'A',input.markerB,'B'],
  ] as const) {
    const result=await read(resource,identity,marker);
    if(!result || ['rate-limited','budget-exhausted','cancelled','unknown'].includes(result.outcome))return inconclusive('Comparison stopped at a block, cancellation, error or auditor budget. Completed evidence is retained.');
    if(result.match) {
      const id=fingerprint(`${resource.public.connectionId}:${resource.url}:${input.boundary}:${input.markerField}:${marker}:${identity}`);
      findings.push({id:'boundary:'+id,fingerprint:id,severity:'high',category:'access-control',disposition:'actionable',status:'observation',confidence:'high',
        title:identity==='anonymous'?'Owner-designated private record readable anonymously':`Cross-${input.boundary} read observed`,
        summary:`${identity==='anonymous'?'The anonymous request':'Account '+identity} returned the expected private record marker for account ${owner}. Both owner reads were verified first. Record ownership, distinct identities and private intent are supplied by the operator.`,
        evidence:`Resource ${resource.public.name}; identity ${identity}; expected ${input.markerField} marker matched (value masked). No credential or row values retained in comparison evidence.`,
        recommendation:'Verify the supplied identities and ownership. Enforce record/tenant authorization on the server and add this case to your regression tests.'});
    }
  }
  return {outcome:findings.length?'boundary-failed':'no-failure-observed',
    detail:findings.length?'A supplied private access boundary failed; review evidence.':'No failure observed for these two records and supplied identities. Other records, roles and policies remain untested.',calls,findings,bytes,durationMs:Date.now()-started};
}
