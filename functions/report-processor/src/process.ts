import type { AuditReport } from '../../../backend/src/domain/finding.js';
import { renderText } from '../../../backend/src/report/render.js';
import { countFindings, processedKeys, type ProcessedSummary, type SeverityCounts } from '../../../backend/src/server/store.js';

const REPORT_KEY = /^reports\/([A-Za-z0-9-]{1,64})\/([a-f0-9]{32})\.json$/;
const ANSI = /\u001b\[[0-9;]*m/g;

export interface ReportLocation { readonly userId: string; readonly scanId: string; readonly summaryKey: string; readonly htmlKey: string }

/** Only objects written by the API under reports/<user>/<scan>.json are processed; everything else is ignored. */
export function parseReportKey(key: string): ReportLocation | null {
  const match = REPORT_KEY.exec(key);
  if (!match) return null;
  const [, userId, scanId] = match as unknown as [string, string, string];
  const keys = processedKeys(userId, scanId);
  return { userId, scanId, summaryKey: keys.summary, htmlKey: keys.html };
}

export function riskLevel(counts: SeverityCounts): ProcessedSummary['riskLevel'] {
  for (const level of ['critical', 'high', 'medium', 'low'] as const) if (counts[level] > 0) return level;
  return 'none';
}

export function summarize(report: AuditReport, now: Date): ProcessedSummary & { readonly counts: SeverityCounts; readonly readableTables: number } {
  const counts = countFindings(report);
  const readableTables = report.tableResults.filter(t => t.status === 'readable').length;
  const level = riskLevel(counts);
  const parts = (['critical', 'high', 'medium'] as const).filter(s => counts[s] > 0).map(s => `${counts[s]} ${s}`);
  const headline = `${level === 'none' ? 'No actionable findings' : `Risk: ${level} (${parts.join(', ') || `${counts.low} low`})`} · ${readableTables} readable table${readableTables === 1 ? '' : 's'}`;
  return { processedAt: now.toISOString(), riskLevel: level, headline, counts, readableTables };
}

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Self-contained, script-free HTML report. All report content is escaped. */
export function renderHtml(report: AuditReport, summary: ReturnType<typeof summarize>): string {
  const text = renderText(report).replace(ANSI, '');
  const rows = (Object.entries(summary.counts) as [string, number][]).map(([s, n]) => `<tr><th>${esc(s)}</th><td>${n}</td></tr>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<meta name="robots" content="noindex"><title>Scan report · ${esc(report.target)}</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;padding:24px 16px;background:#fafafa;color:#111}main{max-width:960px;margin:0 auto}
table{border-collapse:collapse;margin:12px 0}th,td{border:1px solid #ddd;padding:4px 12px;text-align:left}
pre{white-space:pre-wrap;word-break:break-word;background:#fff;border:1px solid #ddd;padding:16px;font:13px/1.45 ui-monospace,monospace}
@media (prefers-color-scheme:dark){body{background:#111;color:#eee}pre{background:#1a1a1a;border-color:#333}th,td{border-color:#333}}</style></head>
<body><main><h1>Scan report</h1>
<p><b>Target:</b> ${esc(report.target)}<br><b>Finished:</b> ${esc(report.finishedAt)}<br><b>Processed:</b> ${esc(summary.processedAt)}</p>
<p><b>${esc(summary.headline)}</b></p>
<table><caption>Findings by severity</caption>${rows}</table>
<h2>Full report</h2><pre>${esc(text)}</pre></main></body></html>
`;
}
