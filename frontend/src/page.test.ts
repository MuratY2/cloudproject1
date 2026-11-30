import { createContext, runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { INDEX_HTML } from './page.js';

describe('dashboard rendering', () => {
  it('renders every table outcome and never claims unknown checks are protected', () => {
    const elements = new Map<string, { innerHTML: string; [key: string]: unknown }>();
    const element = (id: string) => {
      if (!elements.has(id)) elements.set(id, { innerHTML: '', style: {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], scrollIntoView() {} });
      return elements.get(id);
    };
    const context = createContext({ document: { getElementById: element, addEventListener() {} }, window: {},
      __report: { target: 'https://fixture.invalid', findings: [], securedTables: ['blocked'], tablesExamined: 4, incomplete: true, notes: [],
        supabase: { restUrl: 'https://fixture.supabase.co', keys: [
          { kind: 'publishable', value: 'sb_publishable_fixture_public_key_123456', usedForProbing: true },
          { kind: 'secret', value: '<unsafe-key>', usedForProbing: false },
        ] },
        structure: { pages: [{ url: 'https://fixture.invalid/search', title: '<Search>', capture: 'browser', status: 200,
          scripts: ['https://fixture.invalid/app.js'], links: [], forms: [], limitations: [], calls: [
            { kind: 'http', target: 'https://fixture.invalid/api/search', method: 'GET', status: 200, evidence: 'network', source: 'https://fixture.invalid/app.js', line: 3, queryParameters: ['q'], mechanism: 'Browser request observed' },
            { kind: 'rpc', target: 'unused_rpc', method: null, status: null, evidence: 'code', source: 'https://fixture.invalid/app.js', line: null, queryParameters: [], mechanism: 'Literal RPC reference' },
          ] }], scripts: [], technologies: [], routeReferences: [], insights: [], limitations: [] },
        storageBuckets: [{ bucket: 'guessed-bucket', status: 'no-visible-objects', objectCount: 0, severity: 'info', sampleNames: [], detail: 'No observed contents', suggestedFix: '' }],
        tableResults: [
          { table: 'blocked', status: 'denied', rowCount: null, columns: [], detail: 'Permission denied' },
          { table: 'empty', status: 'no-visible-rows', rowCount: 0, columns: [], detail: 'May be empty or filtered' },
          { table: 'uncertain', status: 'unknown', rowCount: null, columns: [], detail: 'Connection reset' },
          { table: '<unsafe>', status: 'not-probed', rowCount: null, columns: [], detail: 'Limit reached' },
          { table: 'missing-candidate', status: 'not-found', rowCount: null, columns: [], detail: 'Candidate absent' },
        ] },
    });
    const script = INDEX_HTML.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    expect(script).toBeDefined();
    runInContext(script!, context); runInContext('render(__report)', context);
    const html = elements.get('results')!.innerHTML;
    expect(elements.get('finding-list')!.innerHTML).toContain('Unknown or untested');
    expect(html).toContain('Page → API / backend map');
    expect(html).toContain('&lt;Search&gt;');
    expect(html).toContain('https://fixture.invalid/api/search');
    expect(html).toContain('Code references (1) — execution unverified');
    expect(elements.get('workspace-nav')!.innerHTML).toContain('aria-selected="true"><span class="lb">Tables & data');
    expect(html).toContain('Optional evidence and coverage');
    expect(html).not.toContain('id="view-supabase" hidden');
    expect(html).toContain('id="view-findings" hidden');
    expect(html).toContain('Empty or filtered'); expect(html).toContain('uncertain');
    expect(html).toContain('Not checked'); expect(html).toContain('&lt;unsafe&gt;');
    expect(html).not.toContain('No exposure found'); expect(html).not.toContain('Write-access test');
    expect(html).toContain('All table names &amp; anonymous access');
    expect(html).toContain('Privileged keys found in public code: 1');
    expect(html).toContain('Requires project access · not checked here');
    expect(html).toContain('id="row-workspace" aria-live="polite"');
    expect(elements.get('row-workspace')!.innerHTML).toContain('id="selected-table-name">empty');
    expect(html).not.toContain('id="table-select"');
    expect(html).toContain('quick-fetch');
    expect(html).toContain('quick-repeat');
    expect(html).toContain('aria-label="Fetch rows from empty"');
    expect(html).not.toContain('aria-label="Fetch rows from blocked"');
    expect(html).toContain('Requests per limit check');
    expect(html).toContain('missing-candidate');
    expect(html).not.toContain('<summary>1 unmatched candidate table names</summary>');
    expect(html).toContain('sb_publishable_fixture_public_key_123456');
    expect(html).toContain('data-copy="sb_publishable_fixture_public_key_123456"');
    expect(html).toContain('Secret key — privileged');
    expect(html).toContain('not used for checks');
    expect(html).toContain('&lt;unsafe-key&gt;');
    expect(html).not.toContain('<unsafe-key>');
    expect(html).toContain('<details class="notesbox"><summary>1 bucket checks with no observed listing</summary>');
    runInContext("window.__tableFilter='unknown'; refreshTableLists()", context);
    const filtered = elements.get('table-overview')!.innerHTML;
    expect(filtered).toContain('uncertain');
    expect(filtered).toContain('&lt;unsafe&gt;');
    expect(filtered).not.toContain('missing-candidate');
    expect(filtered).not.toContain('data-table="blocked"');
    runInContext("window.__tableFilter='all'; document.getElementById('table-search').value='blocked'; refreshTableLists()", context);
    expect(elements.get('table-overview')!.innerHTML).toContain('data-table="blocked"');
    expect(elements.get('table-overview')!.innerHTML).not.toContain('data-table="uncertain"');
  });
  it('selects a readable table in the main viewer and excludes unverified guesses from the picker', () => {
    const elements = new Map<string, any>();
    const element = (id: string) => {
      if (!elements.has(id)) elements.set(id, { innerHTML: '', value: '', style: {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] });
      return elements.get(id);
    };
    const context = createContext({ document: { getElementById: element, addEventListener() {} }, window: {}, __report: {
      target: 'https://fixture.invalid', findings: [], tablesExamined: 2, notes: [],
      tableResults: [{ table: '<readable>', status: 'readable', rowCount: 7, columns: [], detail: 'Positive count' },
        { table: 'missing', status: 'not-found', rowCount: null, columns: [], detail: 'Candidate absent' }],
    } });
    runInContext(INDEX_HTML.match(/<script>([\s\S]*?)<\/script>/)![1]!, context);
    runInContext('render(__report)', context);
    const html = elements.get('table-overview').innerHTML;
    expect(html).toContain('aria-label="Fetch rows from &lt;readable&gt;"');
    expect(html).not.toContain('<readable>');
    expect(elements.get('row-workspace').innerHTML).toContain('id="selected-table-name">&lt;readable&gt;');
    // The rail list is now the single navigator: it carries the readable table and excludes unverified guesses.
    const nav = elements.get('table-nav').innerHTML;
    expect(nav).toContain('&lt;readable&gt;');
    expect(nav).not.toContain('data-table="missing"');
  });
});
