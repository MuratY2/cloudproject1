import { writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Command, CommanderError } from 'commander';
import { runSiteAudit } from '../app/site-audit.js';
import { renderJson, renderText } from '../report/render.js';
import { reportExitCode } from '../report/status.js';

interface CliOptions {
  restUrl?: string; anonKey?: string; reaCmd?: string; iOwnThis?: string;
  json?: boolean; out?: string; only?: string; seedCommon?: boolean;
  concurrency?: string; deep?: boolean; recon?: boolean;
  pages?: string; apiReads?: string;
}

export async function main(argv: readonly string[]): Promise<number> {
  const program = new Command().name('baas-auditor')
    .description('Evidence-based data exposure and API access checks for authorized targets.')
    .argument('<url>', 'website URL; public Supabase credentials are discovered from its code')
    .option('--rest-url <url>', 'project origin or /rest/v1 URL')
    .option('--anon-key <key>', 'anon-role JWT or publishable key; privileged keys are rejected')
    .option('--deep', 'capture scoped anonymous GET requests with the bundled Playwright browser')
    .option('--api-reads <urls>', 'approved known data-read URLs, comma-separated; no credentials in URLs')
    .option('--pages <paths>', 'up to four additional same-origin page paths/URLs, comma-separated')
    .option('--recon', 'alias for --deep')
    .option('--rea-cmd <path>', 'REA executable or .mjs entry point; enables deep discovery')
    .option('--i-own-this <basis>', 'authorization basis recorded in the report')
    .option('--only <tables>', 'limit database checks to these names; skips storage and table hints')
    .option('--no-seed-common', 'disable common table/bucket candidate probing')
    .option('--concurrency <n>', 'integer from 1 to 8 (default 4)')
    .option('--json', 'emit a JSON report')
    .option('--out <file>', 'write the report to a file')
    .allowExcessArguments(false).exitOverride();
  try {
    program.parse([...argv]);
    const options = program.opts<CliOptions>();
    const result = await runSiteAudit(program.args[0]!, {
      ...(options.restUrl !== undefined ? { restUrl: options.restUrl } : {}),
      ...(options.anonKey !== undefined ? { anonKey: options.anonKey } : {}),
      ...(options.reaCmd !== undefined ? { reaCommand: options.reaCmd } : {}),
      ...(options.iOwnThis !== undefined ? { basis: options.iOwnThis } : {}),
      ...(options.only !== undefined ? { onlyTables: options.only.split(',').map(s => s.trim()).filter(Boolean) } : {}),
      ...(options.concurrency !== undefined ? { concurrency: Number(options.concurrency) } : {}),
      ...(options.seedCommon === false ? { seedCommonTables: false } : {}),
      deep: options.deep === true || options.recon === true,
      ...(options.pages !== undefined ? { extraPages: options.pages.split(',').map(s => s.trim()).filter(Boolean) } : {}),
      ...(options.apiReads !== undefined ? { apiReads:options.apiReads.split(',').map(s=>s.trim()).filter(Boolean) } : {}),
    });
    if (!result.ok) { process.stderr.write(`Audit failed (${result.error.kind}): ${result.error.detail}\n`); return 1; }
    const report = result.value.report;
    const output = options.json ? renderJson(report) : renderText(report);
    if (options.out) await writeFile(options.out, output, 'utf8');
    else process.stdout.write(`${output}\n`);
    return reportExitCode(report);
  } catch (cause) {
    if (cause instanceof CommanderError) return cause.code === 'commander.helpDisplayed' ? 0 : 1;
    process.stderr.write(`Audit failed: ${cause instanceof Error ? cause.message : String(cause)}\n`);
    return 1;
  }
}

// npm run audit/dev execute this file directly; imports and bin launchers call main themselves.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv);
}
