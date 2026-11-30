import type { AuditReport } from '../domain/finding.js';

/** Serious findings take precedence; incomplete checks must never pass CI as clean. */
export function reportExitCode(report: AuditReport): number {
  const severities = [...report.findings, ...(report.webFindings ?? []).filter(f=>f.disposition!=='diagnostic')].map(f => f.severity);
  if (severities.some(s => s === 'critical' || s === 'high')) return 2;
  if (report.incomplete || report.tableResults.some(r => r.status === 'unknown' || r.status === 'not-probed') ||
    report.storageBuckets?.some(b => b.status === 'unknown')) return 1;
  return 0;
}
