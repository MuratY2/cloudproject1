import { describe, expect, it } from 'vitest';
import { assembleStructure, describeUrl, extractScriptStructure, pageFromHtml } from './structure.js';

describe('website structure evidence', () => {
  it('keeps API/code relationships without retaining query values or inventing execution', () => {
    const script = extractScriptStructure("fetch('/api/search?token=private-value&q=test'); db.from('profiles'); db.rpc('lookup'); db.storage.from('avatars');",
      'https://site.invalid/_next/page.js', 'https://site.invalid/search');
    expect(script.calls).toHaveLength(4);
    expect(script.calls[0]).toMatchObject({ target: 'https://site.invalid/api/search', queryParameters: ['token', 'q'], evidence: 'code', method: null });
    expect(script.calls.map(c => c.kind)).toEqual(['http', 'table', 'rpc', 'storage']);
    expect(JSON.stringify(script)).not.toContain('private-value');
    expect(describeUrl('https://user:password@site.invalid/api?q=secret#fragment')).toEqual({ url: 'https://site.invalid/api', queryParameters: ['q'] });
  });
  it('reads only actual navigation markup and never treats script text as page links', () => {
    const page = pageFromHtml('<title>Search &amp; results</title><a href="/search?q=secret">Search</a><a href="https://else.invalid">External</a>' +
      '<form action="/api/save" method="post"></form><script src="/shared.js"></script><script>const x="<a href=\'/fake\'>"; fetch("/api/inline")</script>', 'https://site.invalid', 200);
    expect(page.title).toBe('Search & results');
    expect(page.links).toEqual(['https://site.invalid/search']);
    expect(page.scripts).toEqual(['https://site.invalid/shared.js']);
    expect(page.forms).toEqual([{ action: 'https://site.invalid/api/save', method: 'POST' }]);
    expect(page.calls[0]?.target).toBe('https://site.invalid/api/inline');
    expect(page.capture).toBe('html');
  });
  it('associates shared code with loaded pages without calling its references observed requests', () => {
    const page = pageFromHtml('<script src="/shared.js"></script>', 'https://site.invalid/one', 200);
    const script = extractScriptStructure("fetch('/api/items')", 'https://site.invalid/shared.js', page.url);
    const structure = assembleStructure([page, { ...page, url: 'https://site.invalid/two' }], [script]);
    expect(structure.pages.every(p => p.calls[0]?.evidence === 'code')).toBe(true);
    expect(structure.insights.some(i => i.title.includes('share'))).toBe(true);
    expect(structure.insights.some(i => i.title.includes('Browser requests have not'))).toBe(true);
  });
});
