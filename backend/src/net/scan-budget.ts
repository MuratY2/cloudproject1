import { AsyncLocalStorage } from 'node:async_hooks';

export const SCAN_LIMITS={requests:400,bytes:24_000_000,deadlineMs:90_000} as const;
export class ScanBudget {
  readonly controller=new AbortController();
  readonly started=Date.now();
  requests=0;bytes=0;phase='Starting';stoppedReason:string|null=null;
  constructor(readonly limits:{requests:number;bytes:number;deadlineMs:number}=SCAN_LIMITS){}
  stop(reason:string){this.stoppedReason??=reason;this.controller.abort();}
  take():boolean {
    if(Date.now()-this.started>=this.limits.deadlineMs)this.stop('Auditor scan deadline reached. Results are partial.');
    if(this.requests>=this.limits.requests)this.stop('Auditor scan request budget exhausted. Results are partial.');
    if(this.bytes>=this.limits.bytes)this.stop('Auditor scan response-byte budget exhausted. Results are partial.');
    if(this.controller.signal.aborted)return false;this.requests++;return true;
  }
  consume(bytes:number):boolean {if(this.bytes+bytes>this.limits.bytes){this.stop('Auditor scan response-byte budget exhausted. Results are partial.');return false;}this.bytes+=bytes;return true;}
  snapshot(){return {phase:this.phase,requests:this.requests,remainingRequests:Math.max(0,this.limits.requests-this.requests),
    bytes:this.bytes,maxBytes:this.limits.bytes,remainingMs:Math.max(0,this.limits.deadlineMs-(Date.now()-this.started)),stoppedReason:this.stoppedReason};}
}
const context=new AsyncLocalStorage<ScanBudget>();
export const currentScanBudget=()=>context.getStore();
export const scanPhase=(phase:string)=>{const budget=context.getStore();if(budget)budget.phase=phase;};
export async function withScanBudget<T>(budget:ScanBudget,run:()=>Promise<T>):Promise<T>{
  const timer=setTimeout(()=>budget.stop('Auditor scan deadline reached. Results are partial.'),Math.max(1,budget.limits.deadlineMs-(Date.now()-budget.started)));
  try{return await context.run(budget,run);}finally{clearTimeout(timer);}
}
