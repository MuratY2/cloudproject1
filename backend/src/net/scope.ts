import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Agent } from 'undici';

/** Fail closed for non-public destinations, including IPv4-mapped IPv6 and metadata. */
export function isPublicAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a,b] = address.split('.').map(Number) as [number,number];
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 ||
      a === 192 && [0,168].includes(b) || a === 100 && b >= 64 && b <= 127 || a === 198 && [18,19,51].includes(b) || a === 203 && b === 0);
  }
  if (isIP(address) === 6) {
    // Restrict to global unicast; reject mapped addresses and special-use ranges.
    const first = Number.parseInt(address.split(':')[0]!,16);
    return first >= 0x2000 && first < 0x3fff && !/^2002:|^2001:(?:0*:|db8:|0?2:|[12][0-9a-f]:)/i.test(address) && !address.includes('.');
  }
  return false;
}

export async function publicDispatcher(input: string): Promise<Agent> {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      !['', '80', '443'].includes(url.port)) throw new Error('Hosted requests require public HTTP(S) destinations on standard ports.');
  const hostname = url.hostname.replace(/^\[|\]$/g,'');
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!addresses.length || addresses.some(a => !isPublicAddress(a.address))) throw new Error('Internal, reserved or metadata destinations are blocked in hosted mode.');
  const selected = addresses[0]!;
  // Pin the validated answer to the connection. A second DNS lookup cannot rebind it.
  return new Agent({ connect: { autoSelectFamily:false, lookup: (_hostname, _options, callback) => callback(null, selected.address, selected.family) } });
}

export function isDataReadUrl(input: string): boolean {
  try {
    const url = new URL(input);
    const decoded = decodeURIComponent(url.pathname + '?' + [...url.searchParams.keys()].join('&'));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash &&
      !/(?:^|[\/_.?&=-])(?:logout|signout|delete|remove|reset|unsubscribe|activate|verify|confirm|callback|oauth|login|signin|command|execute|rpc|mutation|checkout|purchase|track|collect|analytics|telemetry|send|invite|approve|cancel|start|stop|create|update|write|set|change|clear|import)(?:$|[\/_.?&=-])/i.test(decoded) &&
      ![...url.searchParams.keys()].some(k => /^(action|cmd|command|mutation|operation|query|token|access_token|auth|password|secret|signature|key)$/i.test(k));
  } catch { return false; }
}

export function displayUrl(input: string): string {
  const url = new URL(input); url.hash = '';
  for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '[redacted]');
  return url.href;
}
