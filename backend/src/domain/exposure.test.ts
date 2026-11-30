import { describe, expect, it } from 'vitest';
import { detectKeys, credentialFindings, inspectSample } from './exposure.js';

describe('known safe and vulnerable exposure fixtures', () => {
  it.each([
    [{ name: 'Public University', location: 'Istanbul', avg_salary: 85000 }],
    [{ name: 'Public catalogue', email: 'contact@example.org', price: 15 }],
    [{ password: '', ssn: null, email: 'email' }],
    [],
  ].map(rows => ({ rows })))('does not turn public data or schema-like values into vulnerability findings: %j', ({ rows }) => {
    expect(inspectSample(rows, 'catalog')).toEqual([]);
  });
  it('distinguishes identifiers and public configuration from privileged material', () => {
    const keys = detectKeys('REDACTED_AWS_KEY_ID_FIXTURE AIza' + 'A'.repeat(35) + ' sb_publishable_fixture_public_key_123456', 'fixture.js');
    expect(keys.map(k => k.privilege)).toEqual(['identifier', 'public', 'public']);
    expect(credentialFindings(keys)).toEqual([]);
  });
  it('deduplicates privileged patterns without claiming key validity', () => {
    const secret = 'REDACTED_PAYMENT_KEY_FIXTURE';
    const keys = detectKeys(secret + ' ' + secret, 'fixture.js');
    expect(keys).toHaveLength(1);
    expect(credentialFindings(keys)[0]).toMatchObject({ severity: 'high', confidence: 'high', disposition: 'actionable' });
    expect(JSON.stringify(credentialFindings(keys))).not.toContain(secret);
  });
  it('finds private records and password hashes only after actual sample values', () => {
    expect(inspectSample([{ email: 'patient@example.org', medical_diagnosis: 'private condition' }], 'patients')[0])
      .toMatchObject({ severity: 'high', disposition: 'needs-verification' });
    const findings = inspectSample([{ password_hash: '$2b$12$fixturehashedpasswordvalue' }], 'accounts');
    expect(findings[0]?.title).toContain('Credential');
    expect(JSON.stringify(findings)).not.toContain('$2b$');
  });
  it('changes suppression fingerprints when sample evidence changes', () => {
    const a = inspectSample([{ password_hash: 'fixture-password-hash-one' }], 'accounts');
    const b = inspectSample([{ password_hash: 'fixture-password-hash-two' }], 'accounts');
    expect(a[0]?.fingerprint).not.toBe(b[0]?.fingerprint);
  });
});
