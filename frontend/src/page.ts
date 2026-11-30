/**
 * The dashboard UI. The build splits this document into static files
 * (index.html, app.css, app.js) served from the CDN; the script calls the
 * scan API with the signed-in user's access token.
 */
import { DASHBOARD_CSS } from './design.generated.js';

export const INDEX_HTML = /* html */ `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="robots" content="noindex, nofollow, noarchive, nosnippet" />
<title>baas-auditor</title>
<style>${DASHBOARD_CSS}
.signin-gate{position:fixed;inset:0;z-index:50;display:flex;align-items:center;justify-content:center;background:var(--canvas);padding:16px}
.signin-gate[hidden]{display:none}
.signin-card{max-width:380px;width:100%;background:var(--card);box-shadow:var(--shadow);border-radius:12px;padding:28px;display:flex;flex-direction:column;gap:14px}
#signout-btn{margin:6px 0}</style>
</head>
<body>
<div class="app">
  <aside class="rail" id="rail" aria-label="Database navigation">
    <div class="brand"><span class="mark" aria-hidden="true"></span><span class="bt">baas-auditor</span><span class="bk">Data exposure auditor</span></div>
    <div class="facets">
      <div class="facet"><h3>Workspace</h3><nav id="workspace-nav" aria-label="Report views"></nav></div>
      <div class="search"><input id="table-search" type="search" aria-label="Filter tables" placeholder="Find a table…" autocomplete="off" /><kbd>/</kbd></div>
      <div class="facet"><h3>Anonymous access</h3><div id="status-filters"></div></div>
      <div class="facet"><h3>Tables <span id="table-total">0</span></h3><div id="table-nav"><p class="hint">Scan a target to discover tables.</p></div></div>
    </div>
    <div class="facet"><h3>History</h3><button type="button" class="opt" id="history-btn"><span class="lb">My previous scans</span></button></div>
    <div class="railfoot"><p id="account-line" class="tiny"></p><button type="button" class="btn" id="signout-btn" hidden>Sign out</button><p id="rail-summary">No scan yet</p><p class="tiny">Read-only checks. Rows are fetched only when you ask. Use on infrastructure you own or are authorized to test.</p></div>
  </aside>
  <main class="main">
    <form id="form">
      <div class="bar">
        <button type="button" class="railtoggle" id="railtoggle" aria-label="Open database navigation" aria-expanded="false"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 4h12M2 8h12M2 12h12"/></svg></button>
        <input class="scan-input" id="url" type="text" inputmode="url" aria-label="Website URL" placeholder="Website URL to inspect" required autofocus />
        <button class="btn dark scan" id="scan" type="submit">Scan target</button>
        <button class="btn" id="settings-toggle" type="button" aria-controls="scan-settings" aria-expanded="false">Scan settings</button>
      </div>
      <div id="scan-settings" class="scan-settings" hidden>
        <div class="form-fields">
          <div class="field"><label for="restUrl">Supabase project URL</label><input id="restUrl" type="url" placeholder="Auto-detect or override" /></div>
          <div class="field"><label for="anonKey">Public anon / publishable key</label><input id="anonKey" type="text" placeholder="Auto-detect or override" autocomplete="off" /></div>
          <div class="field"><label for="only">Only these tables</label><input id="only" type="text" placeholder="profiles, orders" /></div>
          <div class="field"><label for="concurrency">Count-check concurrency (1–8)</label><input id="concurrency" type="number" min="1" max="8" placeholder="4" /></div>
        </div>
        <label class="seedline"><input id="seed" type="checkbox" checked /><span>Include common table-name candidates when schema discovery is unavailable.</span></label>
        <details class="notesbox"><summary>Extra website exploration</summary>
          <label class="seedline"><input id="deep" type="checkbox" /><span>Capture anonymous browser network requests. Chromium is included in Docker. Only scoped GET reads are allowed; no imported sessions.</span></label>
          <div class="field"><label for="apiReads">Approved API read URLs (up to 20; one per line)</label><textarea id="apiReads" rows="3" placeholder="/api/catalog&#10;https://project.firebaseio.com/catalog.json&#10;https://firestore.googleapis.com/v1/projects/PROJECT/databases/(default)/documents/catalog"></textarea><p class="hint">Supply known data reads only. These origins become part of this scan’s approved scope. No credentials in URLs.</p></div><div class="field"><label for="pages">Additional same-origin pages (up to 4)</label><input id="pages" type="text" placeholder="/pricing, /dashboard" /></div>
        </details>
      </div>
    </form>
    <header class="bar"><div class="crumbs"><h1 class="workspace-title" id="view-title">Tables &amp; data</h1><span class="n" id="project-label">No target selected</span></div><span class="tierbadge">2026.10.16.10</span></header>
    <div class="global-alert" id="global-alert"></div>
    <div class="summary" id="summary" hidden></div>
    <div class="status" id="status" role="status" aria-live="polite" style="display:none"></div>
    <div class="workspace" id="workspace"><div id="results"></div></div>
  </main>
</div>
<div class="railscrim" id="railscrim"></div>
<div class="signin-gate" id="signin-gate" hidden>
  <div class="signin-card">
    <div class="brand"><span class="mark" aria-hidden="true"></span><span class="bt">baas-auditor</span></div>
    <p>Sign in with your Microsoft account to run scans and see your scan history.</p>
    <button type="button" class="btn dark" id="signin-btn">Sign in with Microsoft</button>
    <p class="hint" id="signin-error"></p>
  </div>
</div>
<script>
const APP = window.APP_CONFIG || {};
function track(name, params) { try { if (typeof window.gtag === 'function') window.gtag('event', name, params || {}); } catch {} }
async function apiFetch(path, init) {
  const options = init || {};
  const headers = Object.assign({}, options.headers || {});
  const token = window.appAuth ? await window.appAuth.getToken() : null;
  if (token) headers.authorization = 'Bearer ' + token;
  return fetch((APP.apiBase || '') + path, Object.assign({}, options, { headers }));
}
const $ = (id) => document.getElementById(id);
const sevOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const SEV = ['critical','high','medium','low','info'];
const VIEWS = [['supabase','Tables & data'],['findings','Findings'],['keys','Keys']];
const FILTERS = [['all','All tables'],['readable','Readable'],['no-visible-rows','Empty / filtered'],['denied','Access denied']];
window.__tableFilter = 'all';
window.__selectedTable = null;
window.__rowReads = [];
window.__rowReadBusy = false;
window.__quickLimit = 25;
window.__repeatAttempts = 5;
window.__report = null;
const narrowViewport = window.matchMedia ? window.matchMedia('(max-width:1080px)') : null;
function syncRailAccessibility() {
  $('rail').inert = !!(narrowViewport && narrowViewport.matches && !$('rail').classList.contains('on'));
}
if (narrowViewport) narrowViewport.addEventListener('change', syncRailAccessibility);
syncRailAccessibility();

function toggleRail(open) {
  $('rail').classList.toggle('on', open);
  $('railscrim').classList.toggle('on', open);
  $('railtoggle').setAttribute('aria-expanded', String(open));
  if (!open && narrowViewport && narrowViewport.matches && $('rail').contains(document.activeElement)) $('railtoggle').focus();
  syncRailAccessibility();
  if (open) $('table-search').focus();
}
$('railtoggle').addEventListener('click', () => toggleRail(!$('rail').classList.contains('on')));
$('railscrim').addEventListener('click', () => toggleRail(false));
$('settings-toggle').addEventListener('click', () => {
  $('scan-settings').hidden = !$('scan-settings').hidden;
  $('settings-toggle').setAttribute('aria-expanded', String(!$('scan-settings').hidden));
});
$('table-search').addEventListener('input', refreshTableLists);
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') toggleRail(false);
  if (e.key === '/' && !['INPUT','TEXTAREA','SELECT'].includes(document.activeElement && document.activeElement.tagName)) {
    e.preventDefault(); toggleRail(true); $('table-search').focus();
  }
});
const loadingMsgs = [
  'Detecting the Supabase backend…',
  'Reading the public schema…',
  'Probing tables (count-only, no data pulled)…',
  'Following the server’s table hints…',
  'Building your report…',
];

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    url: $('url').value.trim(),
    restUrl: $('restUrl').value.trim() || undefined,
    anonKey: $('anonKey').value.trim() || undefined,
    only: $('only').value.trim() || undefined,
    concurrency: $('concurrency').value ? Number($('concurrency').value) : undefined,
    seedCommonTables: $('seed').checked,
    deep: $('deep').checked,
    pages: $('pages').value.trim() || undefined,
    apiReads: $('apiReads').value.trim() || undefined,
  };
  if (!payload.url) return;
  if (window.__gaClientId) payload.gaClientId = window.__gaClientId;
  track('scan_started', { deep_capture: payload.deep });

  setBusy(true);
  window.__report = null;
  window.__backend = null;
  window.__scanId=null;
  if(window.__budgetTimer)clearInterval(window.__budgetTimer);
  $('results').innerHTML = '';
  $('table-nav').innerHTML = '<p class="hint">Discovering tables…</p>';
  $('rail-summary').textContent = 'Scan in progress';
  let i = 0;
  const msgs = ['Scan running: fetching selected pages and checking bounded discovery. Results will show observed coverage.'];
  showStatus('<div class="msg">' + msgs[0] + '</div><button class="btn" id="cancel-scan" type="button">Cancel scan and keep partial results</button>');
  $('cancel-scan').onclick=()=>postJson('/api/cancel',{});
  let pollingScan=false;
  const timer=setInterval(async()=>{if(pollingScan)return;pollingScan=true;try{const p=await postJson('/api/progress',{});const m=document.querySelector('#status .msg');if(m&&p.scan)m.textContent=p.scan.phase+' · '+p.scan.requests+' requests sent · '+p.scan.remainingRequests+' left · '+p.scan.bytes+' / '+p.scan.maxBytes+' bytes · '+Math.ceil(p.scan.remainingMs/1000)+'s left'+(p.scan.stoppedReason?' · '+p.scan.stoppedReason:'');}catch{}finally{pollingScan=false;}},700);

  try {
    const res = await apiFetch('/api/audit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const data = await res.json();
    clearInterval(timer);
    if (!data.ok) { showStatus('<div class="msg">⚠ ' + esc(data.error || 'Scan failed.') + '</div>', true); }
    else { track('scan_completed', { tables_examined: data.report.tablesExamined, findings: data.report.findings.length, saved: !!data.saved }); hideStatus(); $('scan-settings').hidden=true; $('settings-toggle').setAttribute('aria-expanded','false'); window.__backend = data.backend || null; window.__scanId=data.scanId; window.__budget=data.budget; render(data.report); }
  } catch (err) {
    clearInterval(timer);
    showStatus('<div class="msg">⚠ ' + esc(err && err.message ? err.message : String(err)) + '</div>', true);
  } finally { setBusy(false); }
});

function setBusy(b) { $('scan').disabled = b; $('scan').textContent = b ? 'Scanning…' : 'Scan target'; }
function showStatus(html, isErr) { const s = $('status'); s.style.display = 'block'; s.className = 'status' + (isErr ? ' err' : ''); s.innerHTML = html; }
function hideStatus() { $('status').style.display = 'none'; $('status').innerHTML = ''; }

function render(report) {
  const el = $('results');
  window.__report = report;
  window.__tableFilter = 'all';
  $('table-search').value = '';
  window.__rowReads = [];
  window.__rowReadBusy = false;
  window.__selectedTable = null;
  const findings = [...report.findings].sort((a,b) => sevOrder[a.severity]-sevOrder[b.severity]);

  const tables=knownTables();
  $('workspace').scrollTop=0;
  const unchecked=(report.tableResults || []).length-tables.length;
  el.innerHTML =
    '<section class="view-panel" role="tabpanel" aria-labelledby="tab-supabase" data-view="supabase" id="view-supabase">' +
    '<div id="table-explorer"'+(tables.length?'':' hidden')+'><p id="table-budget" class="hint">'+esc(budgetText(window.__budget))+'</p><div id="row-workspace" aria-live="polite"></div></div>'+
    '<details id="api-resources" class="notesbox"'+(tables.length?'':' open')+'><summary>API resources</summary><div id="common-resources"></div></details>'+
    '<details class="notesbox" id="probe-details"><summary>Discovery details'+(unchecked?' · '+unchecked+' unverified names':'')+'</summary><div id="table-overview">'+tableOverviewHtml(report.tableResults)+'</div>'+notesHtml(report.coverageNotes,'Coverage')+'</details>'+
    '<details class="notesbox" id="advanced-checks"><summary>Advanced checks &amp; request history</summary><div id="account-tests"></div><div id="row-usage" class="hint">No row reads yet.</div><div id="request-log"></div>'+databaseCallsHtml(report.structure)+rpcHtml(report.rpcEndpoints)+storageHtml(report.storageBuckets)+'</details></section>'+
    '<section class="view-panel" role="tabpanel" aria-labelledby="tab-findings" data-view="findings" id="view-findings" hidden><div id="data-findings"></div><div id="finding-list"></div><details class="notesbox"><summary>Optional evidence and coverage</summary>'+coverageHtml()+notesHtml(report.notes)+notesHtml(report.coverageNotes,'Coverage limits')+notesHtml(report.cleanupWarnings,'Browser cleanup warnings')+
    '<details class="notesbox"><summary>Website requests, scripts and frameworks</summary>'+structureHtml(report.structure)+deepScanHtml(report.deepScan)+'</details><details class="notesbox"><summary>Configuration diagnostics</summary>'+webFindingsHtml((report.webFindings || []).filter(f=>f.disposition==='diagnostic'))+'</details></details></section>'+
    '<section class="view-panel" role="tabpanel" aria-labelledby="tab-keys" data-view="keys" id="view-keys" hidden>'+keyAlertHtml(report.supabase)+keysHtml(report)+'</section>';
  $('global-alert').innerHTML = keyAlertHtml(report.supabase);
  const sevCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
  for (const f of [...report.findings, ...(report.webFindings || []), ...(report.storageBuckets || []).filter(b => b.status === 'listable')]) if (sevCounts[f.severity] != null) sevCounts[f.severity]++;
  $('summary').hidden = false;
  $('summary').innerHTML = summaryHtml(findings.length, report, sevCounts);
  $('data-findings').innerHTML = report.findings.length ? '<div class="sectiontitle">Readable tables · data exposure</div>' + findings.map(findingHtml).join('') : '';
  refreshFindings();
  renderResources();
  renderNavigation();
  refreshTableLists();
  bindCopy(el);
  $('project-label').textContent = report.supabase && report.supabase.restUrl || report.target;
  $('rail-summary').textContent = tables.length + ' tables found';
  const first=tables.find(t=>t.status==='readable') || tables.find(t=>t.status==='no-visible-rows') || tables[0];
  if(first)selectTable(first.table,false);
  activateView('supabase');
}

function renderNavigation() {
  $('workspace-nav').innerHTML = '<div role="tablist" aria-label="Report views" aria-orientation="vertical">' + VIEWS.map(v => '<button type="button" class="opt view-tab" role="tab" id="tab-' + v[0] + '" aria-controls="view-' + v[0] + '" data-view="' + v[0] + '" tabindex="' + (v[0] === 'supabase' ? '0' : '-1') + '" aria-selected="' + (v[0] === 'supabase') + '"><span class="lb">' + v[1] + '</span></button>').join('') + '</div>';
  const tabs = [...$('workspace-nav').querySelectorAll('.view-tab')];
  tabs.forEach((btn, index) => {
    btn.addEventListener('click', () => { activateView(btn.dataset.view); toggleRail(false); });
    btn.addEventListener('keydown', e => {
      const next = e.key === 'ArrowDown' ? (index + 1) % tabs.length : e.key === 'ArrowUp' ? (index + tabs.length - 1) % tabs.length : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : -1;
      if (next < 0) return;
      e.preventDefault(); activateView(tabs[next].dataset.view); tabs[next].focus();
    });
  });
}
function activateView(name) {
  $('workspace-nav').querySelectorAll('.view-tab').forEach(tab => {
    const active = tab.dataset.view === name;
    tab.setAttribute('aria-selected', String(active)); tab.classList.toggle('on', active); tab.tabIndex = active ? 0 : -1;
  });
  $('results').querySelectorAll('.view-panel').forEach(panel => panel.hidden = panel.dataset.view !== name);
  $('view-title').textContent = (VIEWS.find(v => v[0] === name) || VIEWS[0])[1];
}
function bindCopy(root) {
  root.querySelectorAll('.copy').forEach(btn => btn.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(btn.dataset.copy || ''); btn.textContent = 'Copied'; }
    catch { btn.textContent = 'Select text to copy'; }
  }));
}
function knownTables() {
  return (window.__report && window.__report.tableResults || []).filter(t=>['readable','no-visible-rows','denied'].includes(t.status)).sort((a,b)=>a.table.localeCompare(b.table));
}
function tableStatusText(t) {
  return t.status==='readable'?(t.rowCount==null?'Readable':t.rowCount.toLocaleString()+' readable rows'):t.status==='no-visible-rows'?'Empty or filtered':'Access denied';
}
function filteredTables(tables) {
  const query = ($('table-search').value || '').trim().toLowerCase();
  return (tables || []).filter(t => (window.__tableFilter === 'all' || t.status === window.__tableFilter ||
    window.__tableFilter === 'unknown' && t.status === 'not-probed') &&
    (t.table.toLowerCase().includes(query) || (t.columns || []).some(c => c.toLowerCase().includes(query))));
}
function refreshTableLists() {
  const tables = knownTables();
  const selected = filteredTables(tables);
  $('table-total').textContent = String(tables.length);
  $('status-filters').innerHTML = FILTERS.map(([key, label]) => '<button type="button" class="opt' + (window.__tableFilter === key ? ' on' : '') + '" data-filter="' + key + '" aria-pressed="' + (window.__tableFilter === key) + '"><span class="lb">' + label + '</span><span class="ct">' + tables.filter(t => key === 'all' || t.status === key || key === 'unknown' && t.status === 'not-probed').length + '</span></button>').join('');
  $('status-filters').querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => { window.__tableFilter = btn.dataset.filter; refreshTableLists(); activateView('supabase'); }));
  $('table-nav').innerHTML = selected.length ? selected.map(t => '<button type="button" class="opt table-nav-item" data-table="' + esc(t.table) + '" aria-current="' + (window.__selectedTable === t.table) + '"><span class="lb">' + esc(t.table) + '</span><span class="ct">' + esc(t.rowCount == null ? '—' : t.rowCount.toLocaleString()) + '</span></button>').join('') : '<p class="hint">No matching table names.</p>';
  $('table-nav').querySelectorAll('[data-table]').forEach(btn => btn.addEventListener('click', () => selectTable(btn.dataset.table)));
  if (window.__report) {
    $('table-overview').innerHTML = tableOverviewHtml(window.__report.tableResults || []);
    $('table-overview').querySelectorAll('.table-open').forEach(btn => btn.addEventListener('click', () => selectTable(btn.dataset.table)));
    $('table-overview').querySelectorAll('.quick-fetch').forEach(btn => btn.addEventListener('click', () => {
      if (window.__rowReadBusy) return;
      selectTable(btn.dataset.table, false); loadRows(btn.dataset.table); toggleRail(false);
      $('row-workspace').scrollIntoView({ block: 'start', behavior: 'smooth' });
    }));
    $('table-overview').querySelectorAll('.quick-repeat').forEach(btn => btn.addEventListener('click', () => {
      if (window.__rowReadBusy) return;
      selectTable(btn.dataset.table, false); checkRepeatedReads(btn.dataset.table); toggleRail(false);
      $('row-workspace').scrollIntoView({ block: 'start', behavior: 'smooth' });
    }));
    $('quick-limit')?.addEventListener('input', e => { window.__quickLimit = e.target.value; });
    $('repeat-attempts')?.addEventListener('change', e => { window.__repeatAttempts = Number(e.target.value); });
  }
}
function selectTable(name, focus = true) {
  const table = (window.__report && window.__report.tableResults || []).find(t => t.table === name);
  if (!table || window.__rowReadBusy) return;
  if(!['readable','no-visible-rows','denied'].includes(table.status)){showStatus('<div class="msg">'+esc(table.table)+': '+esc(table.detail)+'</div>',false);return;}
  if (window.__selectedTable === name) {
    activateView('supabase');
    if (focus) { toggleRail(false); $('row-workspace').scrollIntoView({ block: 'nearest' }); }
    return;
  }
  window.__selectedTable = name;
  $('row-workspace').hidden = false;
  const readable = ['readable', 'no-visible-rows'].includes(table.status);
  $('row-workspace').innerHTML = '<div class="row-toolbar"><h2 class="workspace-title" id="selected-table-name">'+esc(name)+'</h2><span class="status-label status-'+esc(table.status)+'">'+esc(tableStatusText(table))+'</span></div>'+
    (readable?rowControlsHtml(table):'<div class="rows-empty"><b>Anonymous access was denied.</b><p>This scan cannot fetch rows from '+esc(name)+'. Choose another table or use an owner-provided account in Advanced checks.</p></div>');
  $('row-workspace').querySelectorAll('.preview-btn[data-table]:not(.next-rows)').forEach(btn => btn.addEventListener('click', () => loadRows(name)));
  $('row-workspace').querySelectorAll('.next-rows').forEach(btn => btn.addEventListener('click', () => loadRows(name, true)));
  $('row-workspace').querySelectorAll('.repeat-btn').forEach(btn => btn.addEventListener('click', () => checkRepeatedReads(name)));
  $('row-workspace').querySelector('.table-repeat-attempts')?.addEventListener('change',e=>{window.__repeatAttempts=Number(e.target.value);});
  refreshTableLists(); activateView('supabase');
  if (focus) { toggleRail(false); $('row-workspace').scrollIntoView({ block: 'nearest' }); }
}
renderNavigation();
refreshTableLists();
$('results').innerHTML = '<div class="empty-panel"><h2 class="workspace-title">Browse your tables and data</h2><p class="hint">Enter an authorized website URL above and scan it. Then choose a table from the dropdown and fetch its rows.</p></div>';

function comparisonHtml(resources) {
  if(resources.length<2)return '<p class="hint">Optional two-account tests require two owner-supplied record read URLs. Add them in Scan settings. These tests have not run.</p>';
  const options=resources.map(r=>'<option value="'+esc(r.id)+'">'+esc(r.backend+' · '+r.name)+'</option>').join('');
  return '<details class="notesbox"><summary>Optional two-account access tests</summary><p class="hint">Provide two known record reads from the same backend and distinct owner account bearer tokens. Confirm both records should be private. Six bounded requests compare owner, anonymous and opposite-account reads. Tokens are sent only to this backend for this action, then discarded; they are excluded from reports. No automatic login or token validation service. Anonymous requests do not include the supplied identities.</p><div class="form-fields">'+
    '<div class="field"><label for="compare-a">Account A record</label><select id="compare-a">'+options+'</select></div><div class="field"><label for="compare-b">Account B record</label><select id="compare-b">'+options+'</select></div>'+
    '<div class="field"><label for="token-a">Account A bearer token</label><input id="token-a" type="password" autocomplete="off" /></div><div class="field"><label for="token-b">Account B bearer token</label><input id="token-b" type="password" autocomplete="off" /></div>'+
    '<div class="field"><label for="marker-field">Top-level record marker field</label><input id="marker-field" value="id" /></div><div class="field"><label for="marker-a">Expected private marker A</label><input id="marker-a" autocomplete="off" /></div><div class="field"><label for="marker-b">Expected private marker B</label><input id="marker-b" autocomplete="off" /></div>'+
    '<div class="field"><label for="boundary">Expected boundary</label><select id="boundary"><option value="user">Separate users</option><option value="tenant">Separate tenants</option></select></div></div>'+
    '<label class="seedline"><input id="expected-private" type="checkbox" /><span>I confirm these are distinct accounts and the supplied records belong to their respective users/tenants and should be private.</span></label><button class="btn" type="button" id="run-compare">Compare read access</button><button class="btn" type="button" id="cancel-compare" hidden>Cancel comparison</button><div id="compare-output" role="status" class="hint">Not tested.</div></details>';
}
async function runComparison() {
  if(window.__rowReadBusy)return;
  const payload={scanId:window.__scanId,resourceA:$('compare-a').value,resourceB:$('compare-b').value,tokenA:$('token-a').value,tokenB:$('token-b').value,markerField:$('marker-field').value,markerA:$('marker-a').value,markerB:$('marker-b').value,boundary:$('boundary').value,expectedPrivate:$('expected-private').checked};
  $('token-a').value='';$('token-b').value='';
  const out=$('compare-output');setReadBusy(true);$('run-compare').disabled=true;$('cancel-compare').hidden=false;
  let active=true,polling=false;
  const timer=setInterval(async()=>{if(polling)return;polling=true;try{const p=await postJson('/api/progress',{scanId:window.__scanId});if(active && p.ok)out.textContent=p.phase+' · '+p.completed+'/'+p.planned+' requests completed · '+budgetText(p.budget);}catch{}finally{polling=false;}},700);
  out.textContent='Verifying owner reads before comparing access…';
  try {
    const data=await postJson('/api/compare',payload);
    if(!data.ok){out.textContent=data.error||'Comparison failed.';return;}
    window.__budget=data.budget;
    out.innerHTML='<p>'+esc(data.outcome)+' · '+esc(data.detail)+'</p><ul>'+data.calls.map(c=>'<li>Identity '+esc(c.identity)+' · '+esc(c.outcome)+' · '+esc(c.status==null?'no response':'HTTP '+c.status)+' · expected marker '+(c.matchedPrivateMarker?'returned':'not returned')+' · '+c.durationMs+'ms · Retry-After '+esc(c.retryAfter||'—')+'</li>').join('')+'</ul><p>'+esc(budgetText(data.budget))+'</p>';
    window.__report.accountTests=data;
    window.__report.webFindings=[...new Map([...(window.__report.webFindings||[]),...data.findings].map(f=>[f.id,f])).values()];refreshFindings();
  }catch{out.textContent='No complete comparison response. Access boundary remains unknown.';}
  finally{payload.tokenA='';payload.tokenB='';active=false;clearInterval(timer);setReadBusy(false);$('run-compare').disabled=false;$('cancel-compare').hidden=true;}
}
function budgetText(b) { return b ? 'Dashboard: ' + b.remaining + ' / ' + b.limit + ' requests left' + (b.retryAfterSeconds ? ' · next slot in ' + b.retryAfterSeconds + 's' : '') : 'Request budget available after a scan'; }
function resourceCardHtml(r) { return '<article class="context-panel resource-card" id="resource-'+esc(r.id)+'"><h3 style="overflow-wrap:anywhere">'+esc(r.name)+'</h3><p>'+esc(r.backend)+' · <span class="resource-state">'+esc(r.anonymous)+'</span> · '+esc(r.rowCount==null?'total unknown':r.rowCount+' visible in count check')+'</p><div class="row-controls"><label>Sample rows <input class="resource-limit" type="number" min="1" max="1000" value="5" /></label><button class="btn resource-read" data-id="'+esc(r.id)+'">Fetch sample</button><button class="btn resource-next" data-id="'+esc(r.id)+'" disabled>Next page</button><label>Repeated reads <select class="resource-attempts"><option>2</option><option selected>5</option><option>10</option></select></label><button class="btn resource-repeat" data-id="'+esc(r.id)+'">Check limits</button><button class="btn resource-cancel" hidden>Cancel</button></div><p class="hint resource-progress" role="status"></p><div class="resource-output"></div><details class="notesbox"><summary>Request evidence &amp; capabilities</summary><p class="hint">Pagination: '+esc(r.pagination)+'</p><ul>'+r.evidence.map(e=>'<li>'+esc(e.source==='code'?'Static reference — execution unverified':e.source==='network'?'Observed request':'Owner supplied read')+' · '+esc(e.request)+' · '+esc(e.location)+' · '+esc(e.status==null?'no response':e.status)+'</li>').join('')+'</ul></details></article>'; }
function selectResource(id) {
  const r=(window.__apiResources || []).find(r=>r.id===id);if(!r || window.__rowReadBusy)return;
  $('api-resource-panel').innerHTML=resourceCardHtml(r);
  $('api-resource-panel').querySelectorAll('.resource-read').forEach(b=>b.addEventListener('click',()=>resourceAction(b.dataset.id,'read')));
  $('api-resource-panel').querySelectorAll('.resource-next').forEach(b=>b.addEventListener('click',()=>resourceAction(b.dataset.id,'read',b.dataset.next)));
  $('api-resource-panel').querySelectorAll('.resource-repeat').forEach(b=>b.addEventListener('click',()=>resourceAction(b.dataset.id,'repeat')));
}
function updateBudget(b) {
  if(b)window.__budget=b;
  for(const id of ['common-budget','table-budget'])if($(id))$(id).textContent=budgetText(window.__budget);
}
function renderResources() {
  const all=window.__report.resources || [];
  const resources=all.filter(r=>!(r.backend==='supabase' && (window.__report.tableResults || []).some(t=>t.table===r.name)));
  window.__apiResources=resources;
  $('api-resources').hidden=!resources.length;
  $('common-resources').innerHTML='<div class="table-picker"><div><label for="resource-select">API resource</label><select id="resource-select">'+resources.map(r=>'<option value="'+esc(r.id)+'">'+esc(r.name)+' · '+esc(r.backend)+'</option>').join('')+'</select></div></div><p id="common-budget" class="hint">'+esc(budgetText(window.__budget))+'</p><div id="api-resource-panel"></div><details class="notesbox"><summary>Backend coverage</summary>'+(window.__report.connections || []).map(c=>'<p>'+esc(c.kind)+' · '+esc(c.limitation)+'</p>').join('')+'</details>';
  $('resource-select').addEventListener('change',e=>selectResource(e.target.value));
  if(resources.length)selectResource(resources[0].id);
  $('account-tests').innerHTML=comparisonHtml(all);
  $('run-compare')?.addEventListener('click',runComparison);
  $('cancel-compare')?.addEventListener('click',()=>postJson('/api/cancel',{scanId:window.__scanId}));
  if(window.__budgetTimer)clearInterval(window.__budgetTimer);
  if(typeof setInterval==='function')window.__budgetTimer=setInterval(async()=>{if(!window.__scanId || window.__rowReadBusy)return;try{const p=await postJson('/api/progress',{scanId:window.__scanId});if(p.budget)updateBudget(p.budget);}catch{}},2000);
}
async function postJson(path,payload) {
  const res=await apiFetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});return res.json();
}
async function resourceAction(id,action,continuation) {
  if(window.__rowReadBusy)return;
  const card=$('resource-'+id), output=card.querySelector('.resource-output'), progress=card.querySelector('.resource-progress'), cancel=card.querySelector('.resource-cancel');
  const limit=Number(card.querySelector('.resource-limit').value), attempts=Number(card.querySelector('.resource-attempts').value);
  if(!Number.isSafeInteger(limit)||limit<1||limit>1000){progress.textContent='Choose 1–1000 rows.';return;}
  setReadBusy(true);$('common-resources').querySelectorAll('button:not(.resource-cancel)').forEach(b=>b.disabled=true);
  cancel.hidden=false;cancel.onclick=()=>postJson('/api/cancel',{scanId:window.__scanId});
  progress.textContent='Sending bounded '+(action==='repeat'?'repeated reads':'sample request')+'…';
  let polling=false, active=true;
  const poll=setInterval(async()=>{if(polling)return;polling=true;try {const p=await postJson('/api/progress',{scanId:window.__scanId});if(p.ok && active){window.__budget=p.budget;progress.textContent=p.phase+' · '+p.completed+'/'+p.planned+' completed · '+p.bytes+' bytes · '+budgetText(p.budget);}}catch{}finally{polling=false;}},600);
  try {
    const data=await postJson('/api/resource-action',{scanId:window.__scanId,resourceId:id,action,limit,attempts,...(continuation?{continuation}:{})});
    if(!data.ok){progress.textContent=data.error||'Action failed.';return;}
    window.__budget=data.budget;
    progress.textContent=data.outcome+' · '+data.detail+' · '+budgetText(data.budget);
    card.querySelector('.resource-state').textContent=data.resource ? data.resource.anonymous : data.outcome;
    if(data.resource)window.__report.resources=window.__report.resources.map(r=>r.id===id?data.resource:r);
    const next=card.querySelector('.resource-next');next.dataset.next=data.next||'';
    // Keep a previous sample visible when a later page is blocked or cancelled.
    if(action==='read' && (data.rows.length || data.outcome==='empty')) {
      output.innerHTML='<p class="hint">'+data.rows.length+' retained rows · '+data.bytes+' response bytes · '+data.durationMs+'ms · '+(data.total==null?'total unknown':'reported total '+data.total)+'</p>'+rowsTableHtml({rows:data.rows.slice(0,200),columns:data.columns.slice(0,50)},true)+'<button class="btn resource-download">Download fetched JSON</button>';
      output.querySelector('.resource-download').onclick=()=>{const u=URL.createObjectURL(new Blob([JSON.stringify(data.rows,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='resource-sample.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);};
    }
    if(action==='repeat')output.insertAdjacentHTML('beforeend','<details class="notesbox" open><summary>Repeated-read responses</summary><ul>'+data.calls.map((c,i)=>'<li>'+(i+1)+': target '+esc(c.status==null?'no response':'HTTP '+c.status)+' · '+esc(c.outcome)+' · '+c.bytes+' bytes · '+c.durationMs+'ms · Retry-After: '+esc(c.retryAfter||'—')+'</li>').join('')+'</ul></details>');
    if(data.findings){window.__report.webFindings=[...new Map([...(window.__report.webFindings||[]),...data.findings].map(f=>[f.id,f])).values()];refreshFindings();}
    if(data.keys && data.keys.length){window.__report.keys=[...new Map([...(window.__report.keys||[]),...data.keys].map(k=>[k.fingerprint,k])).values()];$('view-keys').innerHTML=keysHtml(window.__report);bindCopy($('view-keys'));}
  } catch(e){progress.textContent='No complete dashboard response: '+String(e);}
  finally{active=false;clearInterval(poll);cancel.hidden=true;setReadBusy(false);$('common-resources').querySelectorAll('button:not(.resource-cancel)').forEach(b=>b.disabled=false);$('common-resources').querySelectorAll('.resource-next').forEach(b=>b.disabled=!b.dataset.next);$('common-budget').textContent=budgetText(window.__budget);}
}
function keysHtml(report) {
  return supabaseHtml(report.supabase) + '<div class="sectiontitle">Other recognized keys</div>' + (report.keys || []).filter(k => !k.kind.startsWith('Supabase')).map(k =>
    '<div class="context-panel"><b>' + esc(k.kind) + '</b><p>' + esc(k.privilege) + ' · validity unverified · ' + esc(k.source) + '</p><button class="copy" data-copy="' + esc(k.value) + '">copy</button><pre class="key-value">' + esc(k.value) + '</pre></div>').join('');
}
function refreshFindings() {
  let dismissed = []; try { dismissed = JSON.parse(localStorage.getItem('intended-public') || '[]'); } catch {}
  const all = (window.__report.webFindings || []).filter(f => f.disposition && f.disposition !== 'diagnostic');
  const visible = all.filter(f => !dismissed.includes(f.fingerprint || f.id)).sort((a,b) => sevOrder[a.severity]-sevOrder[b.severity]);
  $('finding-list').innerHTML = '<p class="hint">' + visible.length + ' findings to review. Anonymous reads do not establish intended access. Cross-account test status appears under Data access; no test is implied by anonymous results.</p>' +
    (visible.length ? visible.map(f => '<article class="finding ' + f.severity + '"><h3>' + esc(f.title) + '</h3><p>' + esc(f.summary) + '</p><p class="hint">Observed: ' + esc(f.evidence) + '</p><p>Confidence: ' + esc(f.confidence || 'unverified') + ' · ' + esc(f.disposition) + '</p><p>Next: ' + esc(f.recommendation) + '</p>' + (f.category === 'data-exposure' ? '<button class="btn mark-public" data-fingerprint="' + esc(f.fingerprint || f.id) + '">Mark this evidence as intended public data</button>' : '') + '</article>').join('') : '<div class="empty-panel">No actionable exposure established in completed checks. Review Data access and fetch a sample where authorized. Unknown or untested resources are not a security pass.</div>') +
    (dismissed.length ? '<p class="hint">' + dismissed.length + ' evidence fingerprints marked public in this browser. Changed evidence is reviewed again.</p><button class="btn" id="reset-public">Reset intended-public marks</button>' : '');
  $('finding-list').querySelectorAll('.mark-public').forEach(b => b.addEventListener('click', () => { try { localStorage.setItem('intended-public', JSON.stringify([...dismissed, b.dataset.fingerprint])); } catch {} refreshFindings(); }));
  $('reset-public')?.addEventListener('click', () => { try { localStorage.removeItem('intended-public'); } catch {} refreshFindings(); });
}
function keyAlertHtml(project) {
  const privileged = (project && project.keys || []).filter(k => ['service_role','secret'].includes(k.kind));
  return privileged.length ? '<div class="key-alert"><b>Privileged keys found in public code: ' + privileged.length + '</b><p>Rotate these keys in Supabase and remove them from browser code. They were detected, never used. See the full key inventory below; key validity and project ownership are unverified.</p></div>' : '';
}

function coverageHtml() {
  return '<div class="sectiontitle">What this auditor checks</div><div class="rows-scroll"><table class="rows-table"><thead><tr><th>Check</th><th>What the result establishes</th></tr></thead><tbody>' + [
    ['Public key exposure', 'Searches fetched HTML/scripts for anon JWTs, publishable keys, service_role JWTs and sb_secret_* keys. Privileged keys are reported, never tested. A missing match is not proof no secret exists.'],
    ['Anonymous table access', 'Counts rows visible through the selected public key. Fetch reads rows only on click. Discovery combines API schema, code references and candidate names; it cannot guarantee every table.'],
    ['Repeated reads', 'On click: 2–100 bounded GETs, 500 ms apart. REST row limits are not assumed. Reports target HTTP 429, denied access, errors and successful responses separately. No observed block is not proof of unlimited access.'],
    ['Storage listing', 'Tests root listing for discovered bucket names. An empty listing does not establish that objects or nested paths are private.'],
    ['Functions and sensitive fields', 'Reports RPC names without executing them. Column names can suggest sensitive data; public access may still be intentional and needs your review.'],
    ['Requires project access · not checked here', 'RLS enabled/disabled, policy expressions, complete cross-user/tenant coverage, SECURITY DEFINER grants, function search paths, Auth settings and complete bucket configuration require owner-side evidence. Use Supabase Security Advisor and authenticated role tests.'],
  ].map(([name, detail]) => '<tr><td><b>' + name + '</b></td><td>' + detail + '</td></tr>').join('') + '</tbody></table></div><p class="hint">A public-access scan cannot certify the whole application as secure.</p>';
}

function supabaseHtml(project) {
  if (!project) return '';
  const labels = { anon: 'Anon JWT', publishable: 'Publishable key', service_role: 'Service role JWT — privileged', secret: 'Secret key — privileged' };
  return '<div class="project-panel"><div class="sectiontitle">Supabase project &amp; keys</div>' +
    '<div class="kv"><b>Project URL:</b> ' + esc(project.restUrl || 'Not discovered') + '</div>' +
    '<p class="hint">' + project.keys.filter(k => ['service_role','secret'].includes(k.kind)).length + ' privileged key matches · ' + project.keys.filter(k => ['anon','publishable'].includes(k.kind)).length + ' public key matches. Matches are limited to fetched code.</p>' +
    (project.keys.length ? project.keys.map(k => '<div class="block"><div class="lbl">' + esc(labels[k.kind] || k.kind) +
      ' · ' + (k.usedForProbing ? 'used for anonymous checks' : 'not used for checks') + '</div>' +
      '<button type="button" class="copy" data-copy="' + esc(k.value) + '">copy</button><pre class="key-value">' + esc(k.value) + '</pre></div>').join('') : '<p class="hint">No recognized Supabase keys found in the scanned code.</p>') +
    '<p class="hint">Public anon/publishable keys are expected in browser code. Service role and secret keys are privileged leaks; they are never used for checks. JWT labels use the decoded role, without verifying the signature.</p></div>';
}

function databaseCallsHtml(structure) {
  const calls = (structure && structure.pages || []).flatMap(p => p.calls).filter(c =>
    ['table', 'rpc', 'storage'].includes(c.kind) || /\\/(rest|storage|auth)\\/v1(?:\\/|$)/.test(c.target) || /\\.supabase\\.(co|in)(?:\\/|$)/.test(c.target));
  const unique = [...new Map(calls.map(c => [JSON.stringify([c.kind, c.target, c.method, c.evidence, c.source]), c])).values()];
  return '<div class="sectiontitle">Database calls &amp; code references</div><p class="hint">Network observations and static references are separate evidence. Code references do not prove a call ran.</p>' +
    (unique.length ? '<div class="rows-scroll"><table class="rows-table overview"><thead><tr><th>Database resource</th><th>Method / result</th><th>Evidence / source</th></tr></thead><tbody>' + unique.map(c =>
      '<tr><td>' + esc(c.target) + '<div class="hint">' + esc(c.kind) + '</div></td><td>' + esc(c.method || 'Unverified') + ' · ' + esc(c.status == null ? 'No response observed' : 'HTTP ' + c.status) + '</td><td>' + esc(c.evidence === 'network' ? 'Observed network request' : 'Code reference only') + '<div class="hint">' + esc(c.source || 'Source unavailable') + '</div></td></tr>').join('') + '</tbody></table></div>' : '<p class="hint">No database calls observed in this capture. Supply the project URL and public key in Scan settings if detection missed them.</p>');
}

function structureHtml(structure) {
  if (!structure || !structure.pages.length) return '<div class="card"><b>Website structure unavailable</b><p class="hint">Run a reachable website URL. Enable Explore with REA to capture browser API requests.</p></div>';
  const calls = structure.pages.flatMap(p => p.calls);
  const observed = calls.filter(c => c.evidence === 'network');
  const code = calls.filter(c => c.evidence === 'code');
  const tile = (n, label) => '<div class="tile"><div class="n">' + n + '</div><div class="l">' + label + '</div></div>';
  const list = items => items.length ? '<ul class="structure-list">' + items.map(x => '<li>' + esc(x) + '</li>').join('') + '</ul>' : '<p class="hint">None observed.</p>';
  const callTable = items => !items.length ? '<p class="hint">None in this capture.</p>' : '<div class="rows-scroll"><table class="rows-table call-table"><thead><tr><th>Type / method</th><th>Endpoint or resource</th><th>Status / evidence</th><th>Initiating script or source</th></tr></thead><tbody>' + items.map(c => {
    const purpose = { 'page-data': 'Page data', telemetry: 'Telemetry (inferred)', api: 'API', request: 'Fetch / XHR' };
    return '<tr><td>' + esc(purpose[c.purpose] || c.kind) + '<div class="hint">' + esc(c.method || 'method unverified') + (c.prefetch ? ' · prefetch' : '') + '</div></td><td>' + esc(c.target) + (c.queryParameters.length ? '<div class="hint">Query names: ' + esc(c.queryParameters.join(', ')) + '</div>' : '') + '</td><td>' + (c.status == null ? '—' : esc(c.status)) + '<div class="hint">' + esc(c.mechanism) + (c.producer === 'rea' ? ' · REA AST evidence' : '') + '</div></td><td>' + (c.source ? esc(c.source) + (c.line ? ':' + c.line : '') : '<span class="hint">Initiator unavailable</span>') + (c.pageUrl ? '<div class="hint">Document: ' + esc(c.pageUrl) + '</div>' : '') + '</td></tr>';
  }).join('') + '</tbody></table></div>';
  return '<div class="sectiontitle">How this website works</div>' +
    '<p class="hint">Observed requests ran during the selected page load. Code references appear in scripts associated with that page; they may belong to shared code or require an interaction.</p>' +
    '<div class="tiles">' + tile(structure.pages.length, 'inspected pages') + tile(observed.length, 'observed call patterns') + tile(structure.scripts.length, 'script paths analyzed') + '</div>' +
    (structure.technologies.length ? '<div class="sectiontitle">Technology evidence</div><div class="pills">' + structure.technologies.map(t => '<span class="pill rpc" title="' + esc(t.basis) + '">' + esc(t.name) + '</span>').join('') + '<ul class="structure-list">' + structure.technologies.map(t => '<li>' + esc(t.name) + ': ' + esc(t.basis) + '</li>').join('') + '</ul>' : '') +
    '<div class="structure-insights">' + structure.insights.map(i => '<div class="card"><b>' + esc(i.title) + '</b><p class="hint">' + esc(i.detail) + '</p></div>').join('') + '</div>' +
    '<div class="sectiontitle">Page → API / backend map</div>' + structure.pages.map(p => '<details class="structure-page" open><summary>' + esc(p.title || p.url) + ' <span class="hint">· ' + esc(p.capture) + ' capture' + (p.status == null ? '' : ' · HTTP ' + p.status) + '</span></summary><div class="kv">' + esc(p.url) + '</div>' +
      '<h3>Observed network requests</h3>' + callTable(p.calls.filter(c => c.evidence === 'network')) +
      '<details class="notesbox" style="margin-top:18px"><summary>Code references (' + p.calls.filter(c => c.evidence === 'code').length + ') — execution unverified</summary>' + callTable(p.calls.filter(c => c.evidence === 'code')) + '</details>' +
      '<details class="notesbox" style="margin-top:14px"><summary>Navigation links (' + p.links.length + ') and forms (' + p.forms.length + ')</summary>' + list(p.links) + list(p.forms.map(f => f.method + ' form → ' + f.action + ' (not submitted)')) + '</details>' +
      '<details class="notesbox" style="margin-top:14px"><summary>Scripts associated with this page (' + p.scripts.length + ')</summary>' + list(p.scripts) + '</details>' +
      notesHtml(p.limitations, 'Page coverage') + '</details>').join('') +
    (structure.routeReferences.length ? '<details class="notesbox" style="margin-top:18px"><summary>Route references from REA (' + structure.routeReferences.length + ') — may include framework internals</summary>' + list(structure.routeReferences) + '</details>' : '') +
    '<details class="notesbox" style="margin-top:18px"><summary>Script dependency &amp; source evidence (' + structure.scripts.length + ' scripts, ' + code.length + ' page-associated code references)</summary>' + structure.scripts.map(s => '<details class="structure-page" style="margin-top:10px"><summary>' + esc(s.url) + '</summary><h3>Endpoint / backend references</h3>' + callTable(s.calls) + '<h3>Resolved imports</h3>' + list(s.imports) + '<h3>Original module names from source maps</h3>' + list(s.modules) + '</details>').join('') + '</details>' +
    notesHtml(structure.limitations, 'Structure coverage limits');
}

function deepScanHtml(d) {
  if (!d) return '';
  const pills = (arr) => arr && arr.length ? '<div class="pills">' + arr.map(x => '<span class="pill rpc">' + esc(x) + '</span>').join('') + '</div>' : '<span class="hint">none found</span>';
  return '<div class="sectiontitle">Deep scan (REA) — attack surface</div>' +
    '<div class="card" style="padding:16px">' +
      '<p class="hint" style="margin:0 0 10px">Drove a headless browser and analyzed <b>' + d.scriptsObserved + '</b> loaded script(s)' +
        (d.fingerprints && d.fingerprints.length ? ' · stack: <b>' + esc(d.fingerprints.join(' / ')) + '</b>' : '') +
        ' · source maps: <b>' + (d.sourceMapsAvailable ? 'observed' : 'not observed') + '</b></p>' +
      '<div class="kv"><b>API routes:</b></div>' + pills(d.apiPaths) +
      '<div class="kv" style="margin-top:10px"><b>App routes:</b></div>' + pills(d.routes) +
      (d.endpoints && d.endpoints.length ? '<div class="kv" style="margin-top:10px"><b>Other call targets:</b> ' + esc(d.endpoints.join(', ')) + '</div>' : '') +
    '</div>';
}

function webFindingsHtml(web) {
  if (!web || !web.length) return '';
  const counts = { critical:0, high:0, medium:0, low:0, info:0 };
  for (const f of web) counts[f.severity]++;
  const chips = SEV.filter(s => counts[s] > 0).map(s => '<span class="chip ' + s + '">' + counts[s] + ' ' + s + '</span>').join(' ');
  const cards = web.map(f =>
    '<div class="finding ' + f.severity + '">' +
      '<h3><span class="chip ' + f.severity + '">' + f.severity + '</span>' + esc(f.title) +
        ' <span class="rowtag">· ' + esc(f.category) + '</span></h3>' +
      '<p class="sum">' + esc(f.summary) + '</p>' +
      '<div class="kv"><b>Evidence:</b> ' + esc(f.evidence) + '</div>' +
      '<div class="kv"><b>Fix:</b> ' + esc(f.recommendation) + '</div>' +
    '</div>').join('');
  return '<div class="sectiontitle">Website security &nbsp;' + chips + '</div>' + cards;
}

function storageHtml(buckets) {
  if (!buckets || !buckets.length) return '';
  const card = b => '<div class="finding ' + b.severity + '"><h3><span class="chip ' + b.severity + '">' + b.severity + '</span>' + esc(b.bucket) + ' <span class="rowtag">' + esc(b.status) + '</span></h3><p class="sum">' + esc(b.detail) + '</p>' + (b.sampleNames.length ? '<div class="kv">Sample names: ' + esc(b.sampleNames.join(', ')) + '</div>' : '') + (b.suggestedFix ? detailsBlock('Suggested fix — review before applying', b.suggestedFix, true) : '') + '</div>';
  const visible = buckets.filter(b => b.status === 'listable' || b.status === 'unknown' || b.status === 'denied');
  const quiet = buckets.filter(b => !visible.includes(b));
  return (visible.length ? '<div class="sectiontitle">Storage access to review</div>' + visible.map(card).join('') : '') +
    (quiet.length ? '<details class="notesbox"><summary>' + quiet.length + ' bucket checks with no observed listing</summary>' + quiet.map(card).join('') + '</details>' : '');
}

function rpcHtml(rpcs) {
  if (!rpcs || !rpcs.length) return '';
  return '<div class="sectiontitle">RPC functions to review</div>' +
    '<p class="hint" style="margin:0 0 10px">Names observed in code or advertised by the API. Review execute grants and SECURITY DEFINER behavior. Anonymous callability is unverified; these functions were not executed.</p>' +
    '<div class="pills">' + rpcs.map(r => '<span class="pill rpc">' + esc(r) + '()</span>').join('') + '</div>';
}

function tableOverviewHtml(tables) {
  if (!tables || !tables.length) return '<div class="sectiontitle">All table names &amp; anonymous access</div><p class="hint">No table checks available. Supply the Supabase project origin and public key in Scan settings, or review discovery notes.</p>';
  const labels = { readable: 'Readable', denied: 'Request denied', 'no-visible-rows': 'Empty or filtered', unknown: 'Unknown', 'not-found': 'Not found in anon API', 'not-probed': 'Not checked' };
  const table = items => '<div class="rows-scroll"><table class="rows-table overview"><thead><tr><th>Table / candidate</th><th>Anonymous access</th><th>Visible rows</th><th>Columns</th><th>Actions</th></tr></thead><tbody>' + items.map(t => '<tr' + (t.table === window.__selectedTable ? ' class="selected"' : '') + '><td><button type="button" class="table-name table-open" data-table="' + esc(t.table) + '">' + esc(t.table) + '</button></td><td><span class="status-label status-' + esc(t.status) + '" title="' + esc(t.detail) + '">' + esc(labels[t.status] || t.status) + '</span></td><td>' + (t.rowCount == null ? 'unknown' : t.rowCount.toLocaleString()) + '</td><td class="column-summary">' + (t.columns.length ? esc(t.columns.slice(0, 4).join(', ')) + (t.columns.length > 4 ? ' +' + (t.columns.length - 4) : '') : '<span class="hint">Fetch to discover</span>') + '</td><td>' +
    (['readable', 'no-visible-rows'].includes(t.status) ? '<div class="table-actions"><button type="button" class="preview-btn primary quick-fetch" data-table="' + esc(t.table) + '" aria-label="Fetch rows from ' + esc(t.table) + '">Fetch rows</button><button type="button" class="preview-btn quick-repeat" data-table="' + esc(t.table) + '" aria-label="Check repeated reads of ' + esc(t.table) + '">Check limits</button></div>' : '<button type="button" class="table-open evidence-link" data-table="' + esc(t.table) + '">View evidence</button>') + '</td></tr>').join('') + '</tbody></table></div>';
  const ordered = filteredTables(tables).sort((a, b) => Number(a.status === 'not-found') - Number(b.status === 'not-found') || a.table.localeCompare(b.table));
  return '<div class="sectiontitle">All table names &amp; anonymous access</div>' +
    '<p class="hint">' + ordered.length + ' shown · ' + tables.length + ' names checked. ' + (window.__tableFilter === 'readable' ? 'Readable tables first. Use the sidebar to see denied, empty and other results.' : 'Use the sidebar to filter results.') + '</p>' +
    '<div class="row-controls overview-controls"><div><label for="quick-limit">Rows per fetch</label><input id="quick-limit" type="number" min="1" max="10000" step="1" value="' + esc(window.__quickLimit) + '" /></div><div><label for="repeat-attempts">Requests per limit check</label><input id="repeat-attempts" type="number" min="2" max="100" step="1" value="' + esc(window.__repeatAttempts) + '" /></div><span class="hint">Check limits reads 1 row per request, 500 ms apart. Enter 2–100 per check. Stops on a block.</span></div>' +
    (ordered.length ? table(ordered) : '<p class="hint">No names match the current filter.</p>') +
    '<details class="notesbox"><summary>What these results cover</summary><p class="hint">Counts are rows visible to anon, not total database rows. Empty results do not prove protection. Denied and unknown counts are unavailable. Not found means absent from the anonymous API schema; undiscovered tables may exist.</p></details>';
}

function rowControlsHtml(t) {
  const id=cssId(t.table);
  return '<div class="row-detail" id="rows-'+id+'"><div class="row-controls main-read-controls"><div><label for="limit-'+id+'">Rows to fetch</label><input id="limit-'+id+'" class="row-limit" type="number" min="1" max="10000" step="1" value="'+esc(window.__quickLimit)+'" /></div><button class="preview-btn primary" type="button" data-table="'+esc(t.table)+'">Fetch rows</button><button class="preview-btn next-rows" type="button" data-table="'+esc(t.table)+'" disabled>Next page</button></div>'+
    '<p class="rows-status hint" role="status"></p><div class="rows-out"><div class="rows-empty">No rows fetched from '+esc(t.table)+' yet. Click Fetch rows to view the data.</div></div>'+
    '<details class="notesbox"><summary>More read options</summary><div class="row-controls"><div><label for="offset-'+id+'">Starting offset</label><input id="offset-'+id+'" class="row-offset" type="number" min="0" step="1" value="0" /></div><div><label for="attempts-'+id+'">Repeated requests</label><input id="attempts-'+id+'" class="table-repeat-attempts" type="number" min="2" max="100" step="1" value="'+esc(window.__repeatAttempts)+'" /></div><button class="preview-btn repeat-btn" type="button">Check limits</button></div><p class="hint">'+esc(t.detail)+'</p>'+(t.columns.length?'<p class="hint">Columns: '+esc(t.columns.join(', '))+'</p>':'')+'<p class="hint">Up to 10,000 rows, 5 MB and 30 seconds per fetch. Dashboard budget: 20 upstream requests per rolling minute. Counts describe rows visible to this public identity.</p><div class="row-history"></div></details><div class="repeat-out" role="status"></div></div>';
}

function setReadBusy(busy) {
  window.__rowReadBusy = busy;
  $('scan').disabled = busy;
  $('results').querySelectorAll('.preview-btn, .table-open, .table-nav-item, #quick-limit, #repeat-attempts, .row-controls input, .row-controls select, #resource-select').forEach(btn => btn.disabled = busy);
  $('rail').querySelectorAll('[data-filter], .table-nav-item, #table-search').forEach(btn => btn.disabled = busy);
  if (!busy) $('results').querySelectorAll('.next-rows').forEach(btn => btn.disabled = document.getElementById('rows-' + cssId(btn.dataset.table)).dataset.hasNext !== 'true');
}

async function checkRepeatedReads(table) {
  if (window.__rowReadBusy) return;
  const output = document.getElementById('rows-' + cssId(table)).querySelector('.repeat-out');
  const attempts = window.__repeatAttempts;
  setReadBusy(true);
  output.textContent = 'Checking ' + attempts + ' reads of one row, 500 ms apart…';
  try {
    const res = await apiFetch('/api/repeat-reads', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scanId: (window.__backend || {}).scanId, table, attempts }) });
    const data = await res.json();
    if (!data.ok) { output.textContent = (data.error || 'Check failed.') + (data.retryAfterSeconds ? ' Retry after ' + data.retryAfterSeconds + ' seconds.' : ''); return; }
    output.innerHTML = '<div class="context-panel"><h3>' + esc({ 'rate-limited': 'Target rate limit observed', 'access-denied': 'Target denied access', 'no-block-observed': 'No block observed', inconclusive: 'Check inconclusive' }[data.outcome] || data.outcome) + '</h3><p>' + esc(data.summary) + '</p><p class="hint">' + data.succeeded + ' successful of ' + data.completed + ' sent · ' + data.requested + ' planned · ' + data.bytes.toLocaleString() + ' bytes · ' + data.durationMs + ' ms. Rows were discarded.</p><div class="rows-scroll"><table class="rows-table"><thead><tr><th>Request</th><th>Target response</th><th>Time</th><th>Bytes</th><th>Retry-After</th></tr></thead><tbody>' + data.calls.map((c,i) => '<tr><td>' + (i+1) + '</td><td>' + esc(c.status == null ? 'No response' : 'HTTP ' + c.status) + '</td><td>' + c.durationMs + ' ms</td><td>' + c.bytes + '</td><td>' + esc(c.retryAfter || '—') + '</td></tr>').join('') + '</tbody></table></div></div>';
    window.__rowReads.push({ table, limit: 1, offset: 0, status: res.status, stats: { returned: data.calls.reduce((n,c) => n+c.rows,0), bytes: data.bytes, durationMs: data.durationMs, upstreamRequests: data.completed }, repeated: true });
    updateReadActivity();
  } catch (e) { output.textContent = 'Check failed: ' + String(e); }
  finally { setReadBusy(false); }
}

function updateReadActivity() {
  window.__rowReads = window.__rowReads.slice(-100);
  $('row-usage').textContent = 'Recent actions: ' + window.__rowReads.length + ' · rows received: ' + window.__rowReads.reduce((n,r) => n + (r.stats && r.stats.returned || 0),0) + ' · bytes: ' + window.__rowReads.reduce((n,r) => n + (r.stats && r.stats.bytes || 0),0).toLocaleString();
  $('request-log').innerHTML = window.__rowReads.slice(-10).reverse().map(r => '<div class="kv"><b>' + esc(r.table) + '</b> · ' + (r.repeated ? 'Repeated-read check' : 'Fetch offset ' + r.offset) + '<p class="hint">Dashboard HTTP ' + r.status + (r.stats ? ' · ' + r.stats.upstreamRequests + ' target request(s) · ' + r.stats.bytes.toLocaleString() + ' bytes' : '') + '</p></div>').join('');
}

async function loadRows(table, nextPage = false) {
  if (window.__rowReadBusy) return;
  const box = document.getElementById('rows-' + cssId(table));
  const target = box.querySelector('.rows-out');
  const message = box.querySelector('.rows-status');
  const offsetInput = box.querySelector('.row-offset');
  const limit = Number(box.querySelector('.row-limit').value);
  const offset = nextPage ? Number(box.dataset.nextOffset) : Number(offsetInput.value);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000 || !Number.isSafeInteger(offset) || offset < 0 || offset > Number.MAX_SAFE_INTEGER - limit) {
    message.textContent = 'Enter a row count from 1 to 10,000 and a non-negative integer offset.'; return;
  }
  offsetInput.value = String(offset);
  window.__quickLimit=limit;
  setReadBusy(true);
  message.textContent = 'Fetching '+limit+' rows from '+table+'…';
  try {
    const res = await apiFetch('/api/rows', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scanId: (window.__backend || {}).scanId, table, limit, offset }) });
    const data = await res.json();
    const stats = data.stats;
    updateBudget(data.budget);
    if (data.sampleFindings) { window.__report.webFindings = [...new Map([...(window.__report.webFindings || []), ...data.sampleFindings].map(f => [f.id,f])).values()]; refreshFindings(); }
    window.__rowReads.push({ table, limit, offset, status: res.status, stats });
    window.__rowReads = window.__rowReads.slice(-100);
    const history = window.__rowReads.filter(r => r.table === table);
    box.querySelector('.row-history').innerHTML = '<p>Recent reads of this table (up to 100 dashboard actions):</p><ul>' + history.slice(-10).map(r => '<li>Offset ' + r.offset + ', requested ' + r.limit + ' · dashboard HTTP ' + r.status + (r.stats ? ' · returned ' + r.stats.returned + ' · ' + r.stats.bytes.toLocaleString() + ' bytes · ' + r.stats.durationMs + ' ms · ' + r.stats.upstreamRequests + ' upstream request(s)' : '') + '</li>').join('') + '</ul>';
    updateReadActivity();
    if (!data.ok) { message.textContent=(data.error || 'Read failed.')+(data.retryAfterSeconds?' Retry after '+data.retryAfterSeconds+' seconds.':''); return; }
    box.dataset.nextOffset=String(stats.nextOffset);
    box.dataset.hasNext=String(!stats.exhausted && stats.returned>0);
    message.textContent=data.rows.length+' rows loaded from '+table+' · offset '+offset+(stats.exhausted?' · end of result':'')+(stats.stoppedReason?' · '+stats.stoppedReason:'');
    const inspected = window.__report.tableResults.find(t => t.table === table);
    if (inspected && data.columns.length) { inspected.columns = [...new Set([...inspected.columns, ...data.columns])]; refreshTableLists(); setReadBusy(true); }
    const shown = { ...data, rows: data.rows.slice(0, 200), columns: data.columns.slice(0, 50) };
    target.innerHTML = '<h3 class="fetched-table-title">Data from '+esc(table)+'</h3><p class="hint">Returned ' + stats.returned + ' of ' + stats.requested + ' requested · ' + stats.bytes.toLocaleString() + ' bytes · ' + stats.durationMs + ' ms · ' + stats.upstreamRequests + ' upstream request(s).' +
      (stats.exhausted ? ' End of the current anonymous result.' : ' More rows may exist; use Next page.') + (stats.stoppedReason ? ' Stopped: ' + esc(stats.stoppedReason) : '') +
      (!stats.paginationVerified ? ' Content-Range was unavailable; offset handling could not be verified.' : '') + '</p>' +
      (data.rows.length ? rowsTableHtml(shown, true) : '<div class="rows-empty">No rows returned. The table may be empty or filtered.</div>') +
      (data.rows.length > 200 || data.columns.length > 50 ? '<p class="hint">Showing the first 200 rows and 50 columns. Download contains the full fetched result.</p>' : '') +
      '<button type="button" class="download-rows preview-btn">Download fetched JSON</button>' +
      '<details class="notesbox"><summary>Database request evidence</summary><ul>' + stats.calls.map(c => '<li>GET ' + esc(c.path) + ' · ' + esc(c.status == null ? 'No HTTP response' : 'HTTP ' + c.status) + ' · ' + c.rows + ' rows · ' + c.bytes + ' bytes · ' + c.durationMs + ' ms</li>').join('') + '</ul><p class="hint">These measurements show observed responses, not database CPU usage or proof of target-side rate limiting.</p></details>';
    target.querySelector('.download-rows').addEventListener('click', () => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(data.rows, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a'); a.href = url; a.download = table.replace(/[^a-zA-Z0-9_-]/g, '_') + '-rows.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  } catch (e) { message.textContent='Request failed: '+String(e); }
  finally {
    setReadBusy(false);
  }
}

function rowsTableHtml(data, withHead) {
  const cols = data.columns && data.columns.length ? data.columns : (data.rows[0] ? Object.keys(data.rows[0]) : []);
  const head = withHead ? '<thead><tr>' + cols.map(c => '<th>' + esc(c) + '</th>').join('') + '</tr></thead>' : '';
  const body = data.rows.map(r => '<tr>' + cols.map(c => '<td>' + esc(fmtCell(r[c])) + '</td>').join('') + '</tr>').join('');
  return '<div class="rows-scroll"><table class="rows-table">' + head + '<tbody>' + body + '</tbody></table></div>';
}

function fmtCell(v) {
  if (v === null || v === undefined) return '∅';
  if (typeof v === 'object') return JSON.stringify(v);
  const s = String(v);
  return s.length > 120 ? s.slice(0, 120) + '…' : s;
}

function cssId(s) { return encodeURIComponent(String(s)); }

// One compact summary strip: a status line, an inline KPI row and one caveat,
// replacing the old verdict banner + six stat tiles + severity bar.
function summaryHtml(nFindings, report, counts) {
  const tables = report.tableResults || [];
  const all = [...report.findings, ...(report.webFindings || []), ...(report.storageBuckets || []).filter(b => b.status === 'listable')];
  const serious = all.filter(f => f.severity === 'critical' || f.severity === 'high').length;
  const gaps = all.filter(f => f.severity === 'medium').length;
  const incomplete = report.incomplete || tables.some(t => t.status === 'unknown' || t.status === 'not-probed');
  const cls = serious ? 'bad' : incomplete || gaps ? 'warn' : 'good';
  const title = serious ? serious + ' high-severity finding(s) to review' : incomplete ? 'Overview incomplete — unknown checks remain' : gaps ? gaps + ' configuration issue(s) to review' : 'No high-severity findings in completed checks';
  const number = s => tables.filter(t => t.status === s).length;
  const stat = (n, l) => '<span><b>' + n + '</b>' + l + '</span>';
  const stats = stat(report.tablesExamined, 'checked') + stat(number('readable'), 'readable') + stat(number('denied'), 'denied') +
    stat(number('no-visible-rows'), 'empty / filtered') + stat(number('unknown') + number('not-probed'), 'unknown') +
    stat(tables.reduce((n,t) => n + (t.rowCount || 0), 0).toLocaleString(), 'visible rows');
  const chips = SEV.filter(s => counts[s] > 0).map(s => '<span class="chip ' + s + '">' + counts[s] + ' ' + s + '</span>').join('');
  const note = nFindings ? nFindings + ' table(s) returned positive anonymous row counts; public access may be intentional.' : 'No positive anonymous row counts. Empty results do not prove restrictive policies.';
  return '<div class="summary-card ' + cls + '"><div class="summary-head"><span class="sdot"></span><b>' + esc(title) + '</b>' +
    (chips ? '<span class="sev-inline">' + chips + '</span>' : '') + '</div>' +
    '<div class="statrow">' + stats + '</div>' +
    '<p class="summary-note">' + esc(note) + (incomplete ? ' Failed or unavailable checks remain unknown; see the overview and notes.' : ' These checks do not establish that the whole site is secure.') + '</p></div>';
}

function findingHtml(f) {
  const cols = f.sensitiveColumns && f.sensitiveColumns.length
    ? '<span class="kv-inline">· sensitive: ' + esc(f.sensitiveColumns.join(', ')) + '</span>' : '';
  const rows = (typeof f.rowCount === 'number' && f.rowCount >= 0) ? f.rowCount.toLocaleString() + ' rows readable' : 'count unavailable';
  return '<div class="finding ' + f.severity + '">' +
    '<h3><span class="chip ' + f.severity + '">' + f.severity + '</span>' + esc(f.table) +
      ' <span class="rowtag">· ' + rows + '</span>' + cols + '</h3>' +
    '<p class="sum">' + esc(f.summary) + '</p>' +
    detailsBlock('Reproduce it yourself (count-only)', f.reproduction, false) +
    detailsBlock('Suggested fix — review before applying', f.suggestedFix, true) +
    '</div>';
}

function detailsBlock(label, content, isSql) {
  return '<details class="block"><summary>' + esc(label) + '</summary>' +
    '<div class="blockbody"><button class="copy" data-copy="' + esc(content) + '">copy</button>' +
    '<pre' + (isSql ? ' class="sql"' : '') + '>' + esc(content) + '</pre></div></details>';
}

function notesHtml(notes, label) {
  if (!notes || !notes.length) return '';
  return '<details class="notesbox" style="margin-top:22px"><summary>' + esc(label || 'Scan notes') + ' (' + notes.length + ' note' + (notes.length>1?'s':'') + ')</summary><ul class="notes">' +
    notes.map(n => '<li>' + esc(n) + '</li>').join('') + '</ul></details>';
}

function iconShield() { return '<svg class="vic" viewBox="0 0 24 24" fill="none" stroke="#37d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="M9 12l2 2 4-4"/></svg>'; }
function iconWarn() { return '<svg class="vic" viewBox="0 0 24 24" fill="none" stroke="#f0b429" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.6 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.6a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>'; }
function iconAlert() { return '<svg class="vic" viewBox="0 0 24 24" fill="none" stroke="#ff5a52" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/></svg>'; }

$('history-btn').addEventListener('click', () => { toggleRail(false); showHistory(); });
async function showHistory() {
  hideStatus();
  $('summary').hidden = true;
  $('global-alert').innerHTML = '';
  $('view-title').textContent = 'Scan history';
  $('workspace-nav').querySelectorAll('.view-tab').forEach(tab => { tab.setAttribute('aria-selected', 'false'); tab.classList.remove('on'); });
  $('results').innerHTML = '<p class="hint">Loading your previous scans…</p>';
  try {
    const res = await apiFetch('/api/scans');
    const data = await res.json();
    if (!data.ok) { $('results').innerHTML = '<p class="hint">' + esc(data.error || 'History is unavailable.') + '</p>'; return; }
    track('history_viewed', { scans: data.scans.length });
    $('results').innerHTML = historyHtml(data.scans);
    $('results').querySelectorAll('.open-report').forEach(btn => btn.addEventListener('click', () => openReport(btn.dataset.scan)));
  } catch (e) { $('results').innerHTML = '<p class="hint">History is unavailable: ' + esc(String(e)) + '</p>'; }
}
function historyHtml(scans) {
  if (!scans.length) return '<p class="hint">No saved scans yet. Completed scans are saved here automatically.</p>';
  return '<div class="sectiontitle">Your last ' + scans.length + ' scans</div><div class="rows-scroll"><table class="rows-table"><thead><tr><th>Finished</th><th>Target</th><th>Tables</th><th>Readable</th><th>Findings (critical / high / medium)</th><th>Processing</th><th>Report</th></tr></thead><tbody>' +
    scans.map(s => '<tr><td>' + esc(new Date(s.createdAt).toLocaleString()) + '</td><td>' + esc(s.target) + (s.incomplete ? ' <span class="rowtag">incomplete</span>' : '') + '</td><td>' + s.tablesExamined + '</td><td>' + s.readableTables + '</td><td>' + s.findings.critical + ' / ' + s.findings.high + ' / ' + s.findings.medium + '</td><td>' +
      (s.processed ? esc(s.processed.headline) : 'Waiting for report processing') + '</td><td><button type="button" class="btn open-report" data-scan="' + esc(s.id) + '">Open</button></td></tr>').join('') +
    '</tbody></table></div>';
}
async function openReport(id) {
  const target = window.open('', '_blank');
  try {
    const res = await apiFetch('/api/scans/' + encodeURIComponent(id) + '/report');
    const data = await res.json();
    if (!data.ok) { if (target) target.close(); showStatus('<div class="msg">⚠ ' + esc(data.error || 'Report unavailable.') + '</div>', true); return; }
    track('report_opened', { format: data.format });
    if (target) { target.opener = null; target.location.href = data.url; }
  } catch (e) { if (target) target.close(); showStatus('<div class="msg">⚠ ' + esc(String(e)) + '</div>', true); }
}

function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c])); }
</script>
</body>
</html>`;
