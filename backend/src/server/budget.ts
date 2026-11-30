export class RequestBudget {
  private requests: number[] = [];
  constructor(readonly limit = 20, readonly windowMs = 60_000) {}
  snapshot() {
    const now = Date.now(); this.requests = this.requests.filter(t => now-t < this.windowMs);
    return { limit: this.limit, remaining: Math.max(0,this.limit-this.requests.length),
      retryAfterSeconds: this.requests.length ? Math.max(1, Math.ceil((this.requests[0]!+this.windowMs-now)/1000)) : 0 };
  }
  take(): boolean { if (!this.snapshot().remaining) return false; this.requests.push(Date.now()); return true; }
}
