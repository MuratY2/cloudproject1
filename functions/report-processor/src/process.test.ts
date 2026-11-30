import { describe, expect, it } from 'vitest';
import type { AuditReport } from '../../../backend/src/domain/finding.js';
import { parseReportKey, renderHtml, summarize } from './process.js';

const report = {
  target: 'https://<site>.example', authorizationBasis: 'Owned fixture', startedAt: '2026-11-30T10:00:00.000Z', finishedAt: '2026-11-30T10:01:00.000Z',
  tablesExamined: 2, tablesTotal: 2, securedTables: [], notes: [],
  findings: [{ id: 'f1', table: 'profiles', severity: 'high', title: 'Readable table', summary: 'Readable <profiles>', status: 'observed',
    evidence: { observation: 'count=3', request: 'GET /rest/v1/profiles', response: 'HTTP 200' }, reproduction: 'curl ...', suggestedFix: 'alter table ...', rowCount: 3 }],
  tableResults: [{ table: 'profiles', status: 'readable', rowCount: 3, columns: [], detail: '' }, { table: 'orders', status: 'denied', rowCount: null, columns: [], detail: '' }],
} as unknown as AuditReport;

describe('report processing', () => {
  it('accepts only API-written report keys', () => {
    expect(parseReportKey('reports/user-1/' + 'a'.repeat(32) + '.json')).toEqual({
      userId: 'user-1', scanId: 'a'.repeat(32),
      summaryKey: `processed/user-1/${'a'.repeat(32)}.summary.json`, htmlKey: `processed/user-1/${'a'.repeat(32)}.html`,
    });
    for (const key of ['processed/user-1/' + 'a'.repeat(32) + '.html', 'reports/../x/' + 'a'.repeat(32) + '.json', 'reports/user-1/short.json', 'reports/a/b/' + 'a'.repeat(32) + '.json']) {
      expect(parseReportKey(key)).toBeNull();
    }
  });
  it('summarizes the highest severity and readable tables', () => {
    const summary = summarize(report, new Date('2026-11-30T10:02:00.000Z'));
    expect(summary).toMatchObject({ riskLevel: 'high', readableTables: 1, processedAt: '2026-11-30T10:02:00.000Z' });
    expect(summary.headline).toBe('Risk: high (1 high) · 1 readable table');
    expect(summarize({ ...report, findings: [], tableResults: [] }, new Date()).headline).toBe('No actionable findings · 0 readable tables');
  });
  it('renders a script-free HTML report with escaped content', () => {
    const html = renderHtml(report, summarize(report, new Date()));
    expect(html).toContain('https://&lt;site&gt;.example');
    expect(html).not.toContain('<site>');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/\u001b\[/);
    expect(html).toContain("default-src 'none'");
  });
});
