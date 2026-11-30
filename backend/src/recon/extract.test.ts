import { describe, expect, it } from 'vitest';
import { extractSupabaseCreds, extractTables } from './extract.js';
import { isAnonymousKey } from '../providers/supabase/target.js';

const jwt = (role: string) => [Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'), Buffer.from(JSON.stringify({ role })).toString('base64url'), 'fixture_signature'].join('.');
describe('anonymous credential selection', () => {
  it('never pairs an ambiguous set of projects or public keys automatically',()=>{
    expect(extractSupabaseCreds(`https://one.supabase.co https://two.supabase.co ${jwt('anon')}`).anonKey).toBeNull();
    expect(extractSupabaseCreds('https://one.supabase.co sb_publishable_fixture_public_key_123456 sb_publishable_other_public_key_123456').anonKey).toBeNull();
  });
  it.each(['service_role', 'authenticated', 'unknown'])('never falls back to a %s JWT', role => {
    const result = extractSupabaseCreds(`https://fixture.supabase.co ${jwt(role)}`);
    expect(result.anonKey).toBeNull();
    expect(isAnonymousKey(jwt(role))).toBe(false);
  });
  it('selects an anon JWT in the presence of a privileged key, preserving a leak warning', () => {
    const result = extractSupabaseCreds(`https://fixture.supabase.co ${jwt('service_role')} ${jwt('anon')}`);
    expect(result.anonKey).toBe(jwt('anon'));
    expect(result.warnings[0]).toContain('service_role');
  });
  it('supports publishable keys with URL-safe punctuation and repeated secret detection', () => {
    const text = 'https://fixture.supabase.co sb_publishable_public_-fixture_123456 sb_secret_private_fixture_123456';
    expect(extractSupabaseCreds(text).anonKey).toBe('sb_publishable_public_-fixture_123456');
    expect(extractSupabaseCreds(text).warnings).toEqual(extractSupabaseCreds(text).warnings);
  });
  it('does not misreport a storage bucket as a database table', () => {
    expect(extractTables("db.from('profiles'); db.storage .from('avatars');", null)).toEqual(['profiles']);
  });
  it('retains all recognized key types once without treating arbitrary JWTs as Supabase keys', () => {
    const pub = 'sb_publishable_fixture_public_key_123456';
    const secret = 'REDACTED_PRIVILEGED_KEY_FIXTURE';
    const keys = extractSupabaseCreds(`${jwt('anon')} ${jwt('service_role')} ${pub} ${secret} ${pub} ${secret} ${jwt('authenticated')}`).keys;
    expect(keys).toEqual([{ kind: 'anon', value: jwt('anon') }, { kind: 'service_role', value: jwt('service_role') },
      { kind: 'publishable', value: pub }, { kind: 'secret', value: secret }]);
  });
});
