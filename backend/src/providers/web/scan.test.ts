import { afterEach, describe, expect, it, vi } from 'vitest';
import { scanWebSecurity } from './scan.js';

afterEach(() => vi.unstubAllGlobals());
describe('website findings and incomplete checks', () => {
  it('does not present a public Stripe publishable key as a secret', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(url === 'https://fixture.invalid/'
      ? '<html>pk_live_fixture_public_key_123456</html>' : '{}', { status: url === 'https://fixture.invalid/' ? 200 : 404,
      headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'self'", 'strict-transport-security': 'max-age=10', 'x-frame-options': 'DENY' } })));
    const report = await scanWebSecurity('https://fixture.invalid');
    expect(report.findings.some(f => f.category === 'secrets')).toBe(false);
  });
  it('preserves failed endpoint checks as coverage notes', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/.env')) throw new Error('fixture timeout');
      return new Response('<html></html>', { headers: { 'content-type': 'text/html' } });
    }));
    const report = await scanWebSecurity('https://fixture.invalid');
    expect(report.reachable).toBe(true);
    expect(report.notes.join(' ')).toContain('fixture timeout');
  });
  it('finds a secret in an available source map without elevating the source map itself',async()=>{
    const secret='REDACTED_PAYMENT_KEY_FIXTURE';
    const seen:string[]=[];
    vi.stubGlobal('fetch',vi.fn(async(input:string)=>{
      const path=new URL(input).pathname;
      return new Response(path==='/'?'<script src="/app.js"></script>':path==='/app.js.map'?JSON.stringify({version:3,sources:['fixture.ts'],sourcesContent:[`const key='${secret}'`]}):'{}',
        {status:path==='/'||path==='/app.js.map'?200:404,headers:{'content-type':path==='/'?'text/html':'application/json'}});
    }));
    const result=await scanWebSecurity('https://fixture.invalid',(text,url)=>{if(text.includes(secret))seen.push(url);});
    expect(seen).toContain('https://fixture.invalid/app.js.map');
    expect(result.findings.some(f=>f.category==='secrets'&&f.disposition==='actionable')).toBe(true);
    expect(result.findings.filter(f=>f.category==='source-maps').every(f=>f.severity==='info'&&f.disposition==='diagnostic')).toBe(true);
  });
});
