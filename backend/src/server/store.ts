import type { AuditReport } from '../domain/finding.js';
import type { AuthUser } from './auth.js';

export type SeverityCounts = Record<'critical' | 'high' | 'medium' | 'low' | 'info', number>;

export interface ScanRecord {
  readonly id: string;
  readonly target: string;
  readonly createdAt: string;
  readonly tablesExamined: number;
  readonly readableTables: number;
  readonly findings: SeverityCounts;
  readonly incomplete: boolean;
  readonly reportKey: string;
}

/** Written by the report-processing function after a report object is uploaded. */
export interface ProcessedSummary {
  readonly processedAt: string;
  readonly riskLevel: 'critical' | 'high' | 'medium' | 'low' | 'none';
  readonly headline: string;
}

export interface StoredScan extends ScanRecord {
  readonly processed: ProcessedSummary | null;
}

export interface ReportLink {
  readonly url: string;
  readonly format: 'html' | 'json';
}

/** Persists scan history (database) and full reports (object storage). */
export interface ScanStore {
  save(user: AuthUser, scanId: string, report: AuditReport, meta: { gaClientId?: string }): Promise<ScanRecord>;
  list(user: AuthUser): Promise<StoredScan[]>;
  reportLink(user: AuthUser, scanId: string): Promise<ReportLink | null>;
}

export const SCAN_ID = /^[a-f0-9]{32}$/;
export const USER_KEY = /^[A-Za-z0-9-]{1,64}$/;

export function countFindings(report: AuditReport): SeverityCounts {
  const counts: SeverityCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of [...report.findings, ...(report.webFindings ?? []), ...(report.storageBuckets ?? []).filter(b => b.status === 'listable')]) {
    if (f.severity in counts) counts[f.severity]++;
  }
  return counts;
}

export function scanRecord(user: AuthUser, scanId: string, report: AuditReport): ScanRecord {
  if (!SCAN_ID.test(scanId) || !USER_KEY.test(user.id)) throw new Error('Invalid scan or user identifier.');
  return {
    id: scanId,
    target: report.target,
    createdAt: report.finishedAt,
    tablesExamined: report.tablesExamined,
    readableTables: report.tableResults.filter(t => t.status === 'readable').length,
    findings: countFindings(report),
    incomplete: report.incomplete === true,
    reportKey: `reports/${user.id}/${scanId}.json`,
  };
}

export const processedKeys = (userId: string, scanId: string) => ({
  summary: `processed/${userId}/${scanId}.summary.json`,
  html: `processed/${userId}/${scanId}.html`,
});

/** In-process store for local development and tests. */
export class MemoryScanStore implements ScanStore {
  readonly scans = new Map<string, { record: ScanRecord; report: AuditReport }[]>();
  async save(user: AuthUser, scanId: string, report: AuditReport): Promise<ScanRecord> {
    const record = scanRecord(user, scanId, report);
    this.scans.set(user.id, [{ record, report }, ...(this.scans.get(user.id) ?? [])].slice(0, 20));
    return record;
  }
  async list(user: AuthUser): Promise<StoredScan[]> {
    return (this.scans.get(user.id) ?? []).map(s => ({ ...s.record, processed: null }));
  }
  async reportLink(user: AuthUser, scanId: string): Promise<ReportLink | null> {
    const found = (this.scans.get(user.id) ?? []).find(s => s.record.id === scanId);
    return found ? { url: 'data:application/json;base64,' + Buffer.from(JSON.stringify(found.report)).toString('base64'), format: 'json' } : null;
  }
}
