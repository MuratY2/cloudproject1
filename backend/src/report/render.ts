import pc from 'picocolors';
import { type AuditReport, type Finding, type Severity, SEVERITY_ORDER } from '../domain/finding.js';

const SEVERITY_LABEL: Record<Severity, (s: string) => string> = {
  critical: (s) => pc.bgRed(pc.white(s)),
  high: (s) => pc.red(s),
  medium: (s) => pc.yellow(s),
  low: (s) => pc.cyan(s),
  info: (s) => pc.dim(s),
};

export function renderText(report: AuditReport): string {
  const out: string[] = [];
  const sorted = [...report.findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  out.push(pc.bold(`\nBaaS Audit — ${report.target}`));
  out.push(pc.dim(`Authorization: ${report.authorizationBasis}`));
  out.push(pc.dim(`Examined ${report.tablesExamined}/${report.tablesTotal} selected table/candidate names · ${report.startedAt}`));
  out.push(report.incomplete ? pc.yellow('Overview incomplete: failed or unavailable checks require review.') : pc.dim('Results describe completed checks; they are not proof that the site is secure.'));
  out.push('');

  if (report.structure) {
    out.push('Website structure:');
    out.push(`  ${report.structure.pages.length} inspected page(s), ${report.structure.scripts.length} analyzed script path(s).`);
    if (report.structure.technologies.length) out.push('  Technology evidence: ' + report.structure.technologies.map(t => `${t.name} (${t.basis})`).join('; '));
    for (const insight of report.structure.insights) out.push(`  ${insight.title}: ${insight.detail}`);
    for (const page of report.structure.pages) {
      out.push(`\n  Page: ${page.url}${page.title ? ` — ${page.title}` : ''} (${page.capture} capture)`);
      for (const call of page.calls) out.push(`    [${call.evidence === 'network' ? 'observed request' : 'code reference'}] ${call.purpose ?? call.kind} ${call.method ?? 'method unknown'} ${call.target}${call.status === null ? '' : ` → HTTP ${call.status}`}\n      Source: ${call.source ?? 'initiator unavailable'}${call.line === null ? '' : `:${call.line}`} · ${call.mechanism}`);
      if (!page.calls.length) out.push('    No API requests or associated code references captured.');
      if (page.links.length) out.push(`    Linked pages (not automatically visited): ${page.links.join(', ')}`);
      if (page.forms.length) out.push(`    Forms (not submitted): ${page.forms.map(f => `${f.method} ${f.action}`).join(', ')}`);
      for (const limit of page.limitations) out.push(`    Coverage: ${limit}`);
    }
    for (const limit of report.structure.limitations) out.push(`  Structure coverage: ${limit}`);
    out.push('');
  }

  if (report.supabase) {
    out.push('Supabase project & keys:');
    out.push(`  Project URL: ${report.supabase.restUrl ?? 'not discovered'}`);
    for (const key of report.supabase.keys) out.push(`  ${key.kind} (${key.usedForProbing ? 'used for anonymous checks' : 'not used for checks'}): ${key.value}`);
    if (!report.supabase.keys.length) out.push('  No recognized Supabase keys found.');
    out.push('  Public anon/publishable keys are expected in client code; service_role/secret keys are privileged leaks and are never probed. JWT roles are decoded, not signature-verified.');
    out.push('');
  }

  const counts = tallySeverities(report.findings);
  out.push(
    `Table findings: ` +
      (['critical', 'high', 'medium', 'low', 'info'] as Severity[])
        .filter((s) => counts[s] > 0)
        .map((s) => SEVERITY_LABEL[s](`${counts[s]} ${s}`))
        .join('  ') || 'Table findings: none',
  );
  out.push('');

  if (sorted.length === 0) {
    out.push('No table vulnerability established by count-only checks. Readable public data may be intentional; sample verification and access-boundary tests remain separate.');
  }

  for (const f of sorted) {
    out.push(renderFinding(f));
  }

  if (report.securedTables.length > 0) {
    out.push(`\nAnonymous requests denied — ${report.securedTables.length}: ${report.securedTables.join(', ')}`);
  }

  out.push('\nAll table names & anonymous access (counts are visible to anon, not database totals):');
  if (!report.tableResults.length) out.push('  No database table checks available.');
  for (const table of report.tableResults) out.push(`  ${table.table}: ${table.status} · count ${table.rowCount ?? 'unknown'} — ${table.detail}`);
  if(report.resources?.length){out.push('\nAPI resources (exact requests remain private to the scan):');for(const r of report.resources)out.push(`  ${r.backend} ${r.name}: ${r.anonymous} · pagination ${r.pagination} · ${r.evidence.map(e=>e.source).join(', ')}`);}
  if (report.storageBuckets?.length) {
    out.push('\nStorage overview (root listing only):');
    for (const bucket of report.storageBuckets.filter(b => b.status === 'listable' || b.status === 'unknown' || b.status === 'denied')) out.push(`  [${bucket.severity}] ${bucket.bucket}: ${bucket.status} — ${bucket.detail}`);
  }
  if (report.webFindings?.length) {
    out.push('\nWebsite findings:');
    for (const finding of report.webFindings) out.push(`  [${finding.severity}] ${finding.title}\n    ${finding.summary}\n    ${finding.evidence}\n    ${finding.recommendation}`);
  }
  if (report.rpcEndpoints?.length) out.push(`\nRPC names to review (not executed): ${report.rpcEndpoints.join(', ')}`);

  if (report.notes.length > 0) {
    out.push(pc.dim('\nNotes (inconclusive / errored tables):'));
    for (const note of report.notes) out.push(pc.dim(`  - ${note}`));
  }
  if (report.coverageNotes?.length) out.push('\nCoverage limits:', ...report.coverageNotes.map(note => `  - ${note}`));
  if (report.cleanupWarnings?.length) out.push('\nBrowser cleanup warnings (analysis retained):', ...report.cleanupWarnings.map(note => `  - ${note}`));

  out.push('');
  out.push(pc.dim('Reproduction snippets are count-only reads against your own target. Review suggested SQL before applying.'));
  return out.join('\n');
}

function renderFinding(f: Finding): string {
  const lines: string[] = [];
  lines.push(`${SEVERITY_LABEL[f.severity](`[${f.severity.toUpperCase()}]`)} ${pc.bold(f.title)}`);
  lines.push(`  ${f.summary}`);
  lines.push(`  ${pc.dim('status:')} ${f.status}`);
  if (f.sensitiveColumns && f.sensitiveColumns.length > 0) {
    lines.push(`  ${pc.dim('sensitive columns (inferred):')} ${f.sensitiveColumns.join(', ')}`);
  }
  lines.push(`  ${pc.dim('evidence:')} ${f.evidence.observation}`);
  lines.push(`  ${pc.dim('request:')} ${f.evidence.request}`);
  lines.push(pc.dim('  reproduce:'));
  for (const line of f.reproduction.split('\n')) lines.push(`    ${line}`);
  lines.push(pc.dim('  suggested fix:'));
  for (const line of f.suggestedFix.split('\n')) lines.push(`    ${pc.green(line)}`);
  lines.push('');
  return lines.join('\n');
}

function tallySeverities(findings: readonly Finding[]): Record<Severity, number> {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of findings) counts[f.severity] += 1;
  return counts;
}

export function renderJson(report: AuditReport): string {
  return JSON.stringify(report, null, 2);
}
