import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const root = new URL('../../', import.meta.url);
const source = readFileSync(new URL('src/reference/atlas.css', root), 'utf8').replace(/\r\n/g, '\n');
const rules = [];
const clean = source.replace(/\/\*[\s\S]*?\*\//g, '');
for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  if (!match[1].trim().startsWith('@')) rules.push({ selector: match[1].trim(), declarations: match[2].trim() });
}
const from = (selector, properties) => {
  const rule = rules.find(rule => rule.selector === selector);
  if (!rule) throw new Error(`Missing source selector ${selector}`);
  return rule.declarations.split(';').map(s => s.trim()).filter(Boolean).filter(declaration =>
    !properties || properties.includes(declaration.slice(0, declaration.indexOf(':')).trim()));
};
const aliases = [];
const adapt = (target, sources) => {
  const declarations = sources.flatMap(([selector, properties]) => from(selector, properties));
  aliases.push({ target, sources, declarations });
};
adapt('.workspace', [['.grid', ['flex','min-height','overflow-y','padding']], ['.main', ['min-width']]]);
adapt('.workspace-title', [['.sheethead h2']]);
adapt('.scan-input', [['.search input'], ['.crumbs', ['flex','min-width']]]);
adapt('.scan-settings', [['.sec']]);
adapt('.field', [['.search']]);
adapt('.field label', [['.facet h3']]);
adapt('.field input', [['.search input']]);
adapt('.seedline', [['.opt'], ['.railfoot .tiny', ['font-size','color','line-height']]]);
adapt('.status', [['.codehead']]);
adapt('.sectiontitle', [['.sec h4'], ['.gaterow', ['margin-top']]]);
adapt('.hint,.kv-inline,.rowtag,.rows-count,.row-history', [['.note', ['font-size','line-height']], ['.gpill', ['color']]]);
adapt('.db-grid', [['.grid', ['gap','min-height']], ['.main', ['min-width']]]);
adapt('.db-primary,.db-context', [['.main', ['min-width']]]);
adapt('.tiles', [['.bar', ['gap']], ['.gaterow', ['margin-top']]]);
adapt('.tile', [['.opt', ['padding']], ['.search', ['border-bottom']]]);
adapt('.tile .n', [['.sheethead h2'], ['.kv', ['font-family']]]);
adapt('.tile .l', [['.card .sub', ['font-family','font-size','color']]]);
adapt('.rows-scroll', [['.promptbox', ['overflow','max-height','border','border-radius','margin-top']]]);
adapt('table.rows-table', [['.search input', ['width']], ['pre.code', ['font-family','font-size','line-height']]]);
adapt('table.rows-table th', [['.codehead', ['font-family','font-size','color','background','position','top','z-index']], ['.opt', ['padding']], ['.sheethead', ['border-bottom']], ['.chip', ['white-space']]]);
adapt('table.rows-table td', [['.opt', ['padding']], ['.sheethead', ['border-bottom']], ['.kv dd', ['word-break']]]);
adapt('table.rows-table tr:hover,table.rows-table tr.selected', [['.opt:hover']]);
adapt('.table-name', [['.card .nm'], ['.kv', ['font-family']]]);
adapt('.status-label,.pill,.chip', [['.tag']]);
adapt('.finding,.structure-page,.project-panel,.context-panel', [['.sec']]);
adapt('.row-detail', [['.facet + .facet', ['border-top']], ['.gaterow', ['margin-top']]]);
adapt('.finding h3,.structure-page h3', [['.card .nm'], ['.gaterow', ['margin-top']]]);
adapt('.finding .sum,.notes,.structure-list,.notesbox,.block>summary,.block>.lbl', [['.sec p'], ['.gpill', ['color']]]);
adapt('.notesbox,.block', [['.gaterow', ['margin-top']]]);
adapt('.block>summary,.notesbox>summary,.row-detail>summary', [['.opt', ['cursor','padding']], ['.card .nm', ['font-size','font-weight']]]);
adapt('pre,.key-value', [['pre.code'], ['.promptbox', ['white-space']], ['.kv dd', ['word-break']]]);
adapt('.key-value', [['.promptbox', ['border','border-radius','background']], ['.search input', ['padding']]]);
adapt('.copy,.preview-btn', [['.btn']]);
adapt('.copy:hover,.preview-btn:hover', [['.btn:hover']]);
adapt('.preview-btn.primary', [['.btn.dark']]);
adapt('.kv', [['.note', ['font-size','line-height']], ['.gaterow', ['margin-top']]]);
adapt('.row-controls,.pills,.row-toolbar', [['.gaterow']]);
adapt('.row-controls input,.row-limit,.row-offset', [['.search input']]);
adapt('.row-controls select', [['.search input']]);
adapt('.table-actions,.overview-controls', [['.gaterow']]);
adapt('.key-alert', [['.sec'], ['.promptbox', ['border','border-radius','background']]]);
adapt('.row-controls label', [['.card .sub', ['font-family','font-size','color']]]);
adapt('.row-controls>div', [['.crumbs', ['flex','min-width']]]);
adapt('.row-controls input', [['.btn.zval', ['min-width']]]);
adapt('.rows-out,.row-history', [['.gaterow', ['margin-top']]]);
adapt('.empty-panel', [['.empty']]);
adapt('.read-budget', [['.railfoot']]);
adapt('.structure-insights', [['.gaterow']]);
adapt('.structure-insights .card', [['.sec']]);
adapt('.view-tabs', [['.tabs']]);
adapt('.context-sticky', [['.codehead', ['position','top']]]);
// Layout adaptations change arrangement/semantics. Visual measurements above
// are selected mechanically from the frozen Atlas source, not retyped.
const layout = `
[hidden]{display:none!important}
.db-grid{display:grid;grid-template-columns:minmax(0,1fr);align-items:start}
.db-context{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
.db-context .project-panel{grid-column:1/-1}
.context-sticky{position:static}
.overview-controls{justify-content:flex-start}
.overview-controls>div{flex:0 1 180px}
.overview-controls>.hint{flex:1 1 240px}
.table-actions{flex-wrap:nowrap}
.table-actions .preview-btn{white-space:nowrap}
.column-summary{max-width:220px}
.evidence-link{text-decoration:underline}
#row-workspace{scroll-margin-top:20px}
.table-picker{display:flex;align-items:end;gap:16px;flex-wrap:wrap;margin-bottom:12px}
.table-picker>div{flex:1 1 280px;min-width:0;max-width:680px}
.table-picker label{display:block;margin-bottom:6px;font-weight:600}
.table-picker select{width:100%;min-height:42px;border:1px solid var(--t-line);border-radius:6px;background:var(--c-white);color:var(--t-text);padding:8px 12px;font:inherit}
.row-controls.main-read-controls>div{flex:0 1 140px}
.main-read-controls .primary{background:var(--c-black);color:var(--c-white);border-radius:6px;padding:8px 18px}
.rows-status{min-height:24px;margin-top:12px}
.fetched-table-title{margin-bottom:8px}
#table-budget{margin-bottom:18px}
#table-overview>.rows-scroll{max-height:60vh}
.key-alert{margin-bottom:20px;border-left:4px solid var(--c-black)}
.tiles{display:grid;grid-template-columns:repeat(6,minmax(0,1fr))}
.form-fields{display:grid;grid-template-columns:repeat(auto-fit,minmax(var(--rail),1fr))}
table.rows-table{border-collapse:collapse;text-align:left}
table.rows-table td{vertical-align:top}
.row-controls{align-items:end;flex-wrap:wrap}
.row-controls>div{flex:1 1 140px}
.row-controls label{display:block}
.row-controls select{width:100%}
.row-controls input{box-sizing:border-box}
.context-sticky{align-self:start}
.table-name{text-align:left;overflow-wrap:anywhere}
.opt .lb{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.railfoot a{text-decoration:underline}
.kv{display:block}
.copy{position:static}
.preview-btn:disabled,button:disabled{opacity:revert;cursor:not-allowed;color:var(--t-small)}
.view-panel,.status,.workspace{overflow-wrap:anywhere}
.table-nav-item[aria-current=true]{background:var(--c-superlight)}
@media(max-width:1080px){.db-grid{grid-template-columns:minmax(0,1fr)}}
@media(max-width:720px){
 .tiles{grid-template-columns:repeat(3,minmax(0,1fr))}.bar form{flex-wrap:wrap}.form-fields,.db-context{grid-template-columns:minmax(0,1fr)}
 .row-controls{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.row-controls input{width:100%}.overview-controls>.hint{grid-column:1/-1}
 .overview thead{display:none}.overview tbody{display:block}.overview tr{display:grid;grid-template-columns:minmax(0,1fr) auto;border-bottom:1px solid var(--t-line)}
 .overview td{display:block;border:0!important}.overview td:first-child{grid-column:1;grid-row:1}.overview td:nth-child(2){grid-column:1;grid-row:2}
 .overview td:nth-child(3){grid-column:1;grid-row:3}.overview td:nth-child(3)::before{content:'Visible rows: ';color:var(--t-secondary)}
 .overview .column-summary{display:none}.overview td:last-child{grid-column:2;grid-row:1/span 3;align-self:center}.overview .table-actions{flex-direction:column;align-items:stretch}
 .overview-controls{align-items:start}
}
:root{--sev-critical:#1A1A1A;--sev-high:#4D4D4D;--sev-medium:#8D8D8D;--sev-low:#BDBDBD;--sev-info:#E0E0E0}
.finding{border-left:3px solid var(--t-line);padding-left:14px}
.finding.critical{border-left-color:var(--sev-critical)}.finding.high{border-left-color:var(--sev-high)}
.finding.medium{border-left-color:var(--sev-medium)}.finding.low{border-left-color:var(--sev-low)}.finding.info{border-left-color:var(--sev-info)}
.summary{margin:0 0 6px}
.global-alert:empty{display:none}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important;transition:none!important}}

/* =========================================================================
   Auditor theme — a restrained colour system and surface/layout polish layered
   on top of the deliberately colourless Atlas chrome. Kept in this adaptation
   layer (not the frozen reference) so sourced measurements stay intact.
   Teal is the single brand/interactive accent; a tuned warm→cool ramp carries
   severity, where colour does real scanning work. Nothing neon, no gradients.
   ========================================================================= */
:root{
  --accent:#0F766E;--accent-hover:#0B5E57;--accent-soft:#E6F2F0;
  --canvas:#F6F8F9;--surface:#fff;--shadow:0 1px 2px rgba(16,24,40,.05);
  --ok:#067647;--ok-bg:#ECFDF3;
  --sev-critical:#B42318;--sev-high:#C4320A;--sev-medium:#B54708;--sev-low:#175CD3;--sev-info:#667085;
  --sev-critical-bg:#FEF3F2;--sev-high-bg:#FFF4ED;--sev-medium-bg:#FFFAEB;--sev-low-bg:#EFF8FF;--sev-info-bg:#F2F4F7;
}
/* canvas vs. surfaces: faint content field so real cards read as deliberate panels */
.main{background:var(--canvas)}
form#form,.main>.bar{background:var(--surface)}
#summary,#status,#global-alert{padding-left:22px;padding-right:22px}
#summary{padding-top:18px}
/* brand + interactive accent */
.brand .mark{border-color:var(--accent)}.brand .mark::after{background:var(--accent)}
a,.evidence-link,.railfoot a{color:var(--accent)}
.opt.on{background:var(--accent);color:#fff}.opt.on .ct,.opt.on .df{color:rgba(255,255,255,.82)}
.btn.dark,.preview-btn.primary,.main-read-controls .primary{background:var(--accent);border-color:var(--accent);color:#fff}
.btn.dark:hover,.preview-btn.primary:hover,.main-read-controls .primary:hover{background:var(--accent-hover);border-color:var(--accent-hover)}
input:focus,textarea:focus,select:focus,.search input:focus,.field input:focus,.scan-input:focus{border-color:var(--accent);outline:3px solid var(--accent-soft);outline-offset:0}
.btn:focus-visible,button:focus-visible,.opt:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
::selection{background:var(--accent);color:#fff}
/* one compact summary card replaces the old verdict banner + six stat tiles + bar */
.summary-card{background:var(--surface);border:1px solid var(--t-line);border-left-width:4px;border-radius:10px;padding:14px 18px;margin:16px 0 8px;box-shadow:var(--shadow)}
.summary-card.good{border-left-color:var(--ok)}
.summary-card.warn{border-left-color:var(--sev-medium)}
.summary-card.bad{border-left-color:var(--sev-critical)}
.summary-head{display:flex;align-items:center;gap:10px}
.summary-head b{font-size:15px;color:var(--t-heading);letter-spacing:-.01em}
.summary-head .sdot{flex:none;width:9px;height:9px;border-radius:50%;background:var(--t-small)}
.summary-card.good .sdot{background:var(--ok)}.summary-card.warn .sdot{background:var(--sev-medium)}.summary-card.bad .sdot{background:var(--sev-critical)}
.sev-inline{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}
.statrow{display:flex;flex-wrap:wrap;gap:6px 0;margin-top:13px}
.statrow>span{display:flex;align-items:baseline;gap:7px;padding:1px 18px;border-left:1px solid var(--t-line);font-size:12px;color:var(--t-small);white-space:nowrap}
.statrow>span:first-child{padding-left:0;border-left:0}
.statrow>span b{font-family:var(--mono);font-size:19px;color:var(--t-heading);font-variant-numeric:tabular-nums;letter-spacing:-.02em}
.summary-note{font-size:12px;color:var(--t-secondary);margin:11px 0 0;max-width:none}
@media(max-width:720px){.statrow>span{padding:1px 12px}.statrow>span b{font-size:16px}}
/* stat tiles → proper cards (still used by the website-structure view) */
.tiles{gap:12px;margin-top:16px}
.tile{background:var(--surface);border:1px solid var(--t-line);border-radius:10px;padding:13px 15px;box-shadow:var(--shadow)}
.tile .n{font-size:23px;letter-spacing:-.02em;color:var(--t-heading);line-height:1.1}
.tile .l{color:var(--t-small);margin-top:3px}
/* severity badges */
.chip.critical{color:var(--sev-critical);border-color:var(--sev-critical);background:var(--sev-critical-bg)}
.chip.high{color:var(--sev-high);border-color:var(--sev-high);background:var(--sev-high-bg)}
.chip.medium{color:var(--sev-medium);border-color:var(--sev-medium);background:var(--sev-medium-bg)}
.chip.low{color:var(--sev-low);border-color:var(--sev-low);background:var(--sev-low-bg)}
.chip.info{color:var(--sev-info);border-color:var(--t-line);background:var(--sev-info-bg)}
.chip.critical,.chip.high,.chip.medium,.chip.low,.chip.info{text-transform:capitalize;font-weight:500}
/* findings and side panels as cards on the canvas */
.finding{background:var(--surface);border:1px solid var(--t-line);border-left-width:3px;border-radius:10px;padding:16px 18px;margin-bottom:12px;box-shadow:var(--shadow)}
.project-panel,.context-panel,.structure-insights .card{background:var(--surface);border:1px solid var(--t-line);border-radius:10px;padding:16px 18px;margin-bottom:12px}
.key-alert{background:var(--sev-critical-bg);border:1px solid var(--sev-critical);border-left:4px solid var(--sev-critical);border-radius:10px}
.key-alert b{color:var(--sev-critical)}
/* anonymous-access status pills: subtle, not alarmist (readable≠verdict) */
.status-label{font-weight:500}
.status-label.status-readable{color:var(--sev-medium);background:var(--sev-medium-bg);border-color:var(--sev-medium)}
.status-label.status-denied{color:var(--ok);background:var(--ok-bg);border-color:var(--ok)}
.status-label.status-no-visible-rows,.status-label.status-unknown{color:var(--t-secondary);background:var(--sev-info-bg)}
/* quiet the request-budget line so it stops headlining the content */
#table-budget,#common-budget{font-size:11px;color:var(--t-small);margin:0 0 14px}
/* keep the data grid legible on the tinted canvas */
table.rows-table th{background:#F9FAFB}
.rows-scroll{background:var(--surface)}
`;
const css = source + '\n/* Mechanically sourced aliases for auditor semantics */\n' + aliases.map(a => `${a.target}{${a.declarations.join(';')}}`).join('\n') + layout;
const generated = '// Generated by tools/design/generate.mjs. Edit the mappings, not this file.\n' +
  'export const DASHBOARD_CSS = ' + JSON.stringify(css) + ';\n';
const output = new URL('src/design.generated.ts', root);
const provenance = { source: 'saasdesign/atlas/style.css', upstream: 'Aircenter light application chrome as adapted in Atlas',
  sha256: createHash('sha256').update(source).digest('hex'), sourcedAliasDeclarations: aliases.reduce((n,a) => n + a.declarations.length, 0),
  aliases: aliases.map(({target,sources}) => ({target,sources})), layoutAdaptations: layout.trim().split('\n') };
if (process.argv.includes('--check')) {
  if (readFileSync(output, 'utf8').replace(/\r\n/g,'\n') !== generated) throw new Error('Dashboard CSS differs from the source emitter. Run npm run design:generate.');
  if (readFileSync(new URL('src/reference/provenance.json',root), 'utf8').replace(/\r\n/g,'\n') !== JSON.stringify(provenance,null,2)+'\n') throw new Error('Dashboard provenance differs from the source emitter.');
  console.log(`Atlas source verified; ${provenance.sourcedAliasDeclarations} aliased declarations retain their original source values.`);
} else {
  writeFileSync(output, generated);
  writeFileSync(new URL('src/reference/provenance.json',root), JSON.stringify(provenance,null,2)+'\n');
  console.log(`Generated dashboard CSS from Atlas (${provenance.sourcedAliasDeclarations} sourced alias declarations).`);
}
