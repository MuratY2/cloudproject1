import { createHash } from 'node:crypto';
import type { WebFinding } from './finding.js';

export interface DetectedKey {
  readonly fingerprint: string;
  readonly kind: string;
  readonly value: string;
  readonly privilege: 'public' | 'identifier' | 'privileged' | 'unknown';
  readonly validity: 'unverified';
  readonly source: string;
}
export const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);

/** Matching is local only. Discovered credentials are never used to validate themselves. */
export function detectKeys(text: string, source: string): DetectedKey[] {
  const rules: [string, DetectedKey['privilege'], RegExp][] = [
    ['AWS access-key ID (secret not established)', 'identifier', /(?:AKIA|ASIA)[A-Z0-9]{16}/g],
    ['Firebase / Google client configuration', 'public', /AIza[\w-]{35}/g],
    ['Supabase publishable key', 'public', /sb_publishable_[\w-]{16,}/g],
    ['Stripe publishable key', 'public', /pk_(?:live|test)_[A-Za-z0-9]{16,}/g],
    ['Supabase secret key', 'privileged', /sb_secret_[\w-]{16,}/g],
    ['Stripe live secret', 'privileged', /sk_live_[A-Za-z0-9]{16,}/g],
    ['Private key', 'privileged', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]{20,}?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g],
    ['Database connection credential', 'privileged', /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s"'<>:@]+:[^\s"'<>@]+@[^\s"'<>]+/g],
    ['Slack token', 'privileged', /xox[baprs]-[A-Za-z0-9-]{16,}/g],
    ['AWS secret access key', 'privileged', /(?:aws_secret_access_key|secretAccessKey)["']?\s*[:=]\s*["']([A-Za-z0-9/+]{40})["']/gi],
  ];
  const found = new Map<string, DetectedKey>();
  for (const [kind, privilege, pattern] of rules) for (const match of text.matchAll(pattern)) {
    const value = match[1] ?? match[0];
    const id = fingerprint(value);
    found.set(id, { fingerprint: id, kind, value, privilege, validity: 'unverified', source });
  }
  for (const match of text.matchAll(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)) {
    try {
      const payload = JSON.parse(Buffer.from(match[0].split('.')[1]!, 'base64url').toString());
      if (!['anon', 'service_role'].includes(payload.role)) continue;
      const id = fingerprint(match[0]);
      found.set(id, { fingerprint: id, kind: `Supabase ${payload.role} JWT`, value: match[0],
        privilege: payload.role === 'anon' ? 'public' : 'privileged', validity: 'unverified', source });
    } catch { /* malformed JWT is not evidence */ }
  }
  return [...found.values()];
}

export function credentialFindings(keys: readonly DetectedKey[]): WebFinding[] {
  return keys.filter(k => k.privilege === 'privileged').map(k => ({
    id: `credential:${k.fingerprint}`, fingerprint: k.fingerprint, severity: 'high', category: 'secrets',
    title: `Exposed ${k.kind}`, status: 'observation', confidence: 'high', disposition: 'actionable',
    summary: 'A privileged credential pattern is present in publicly served content. Its validity and permissions are unverified.',
    evidence: `Observed in ${k.source}; value masked in findings. Fingerprint ${k.fingerprint}. Never used for a request.`,
    recommendation: 'Confirm ownership, revoke or rotate the credential, and remove it from public assets. Review access logs.',
  }));
}

/** Small explicit samples only. Names, counts, locations, salary averages and field names alone are not leaks. */
export function inspectSample(rows: readonly unknown[], resource: string): WebFinding[] {
  const keys = detectKeys(JSON.stringify(rows.slice(0, 25)), resource);
  const findings = credentialFindings(keys);
  const fields = new Set<string>();
  let credential = false;
  let personal = false;
  for (const row of rows.slice(0, 25)) {
    if (!row || typeof row !== 'object') continue;
    const entries = Object.entries(row);
    const populated = (pattern: RegExp, valueTest: (v: string) => boolean) => entries.some(([k, v]) => {
      if (!pattern.test(k) || typeof v !== 'string' || !valueTest(v)) return false;
      fields.add(k); return true;
    });
    credential ||= populated(/^(password(?:_hash)?|passwd|refresh_token|session_secret)$/i, v => v.length >= 12 && !/^(?:redacted|masked|\*+|example|placeholder)/i.test(v));
    const contact = populated(/^(email|e_mail)$/i, v => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v));
    const privateContext = entries.some(([k,v]) => /^(ssn|national_id|medical_diagnosis|diagnosis|iban|date_of_birth|dob)$/i.test(k) && typeof v === 'string' && v.length >= 4);
    if (contact && privateContext) { personal = true; for (const [k] of entries) if (/ssn|national_id|diagnosis|iban|birth|dob/i.test(k)) fields.add(k); }
  }
  if (credential || personal) {
    const id = fingerprint(`${resource}:${credential ? 'credentials' : 'personal-records'}:${[...fields].sort()}:${fingerprint(JSON.stringify(rows.slice(0,25)))}`);
    findings.push({ id: `sample:${id}`, fingerprint: id, severity: 'high', category: 'data-exposure',
      title: credential ? 'Credential-like values returned anonymously' : 'Potential private personal records returned anonymously',
      status: 'observation', confidence: credential ? 'high' : 'medium', disposition: 'needs-verification',
      summary: 'Anonymous sample access is confirmed. Whether these records are real and intended to be public requires owner verification.',
      evidence: `Resource ${resource}; populated fields: ${[...fields].sort().join(', ')}. Sample values masked; at most 25 rows inspected.`,
      recommendation: 'Verify the dataset and intended audience. Restrict reads using authorization policies if private; rotate any real exposed credentials.' });
  }
  return findings;
}
