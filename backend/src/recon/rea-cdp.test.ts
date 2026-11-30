import { describe, expect, it } from 'vitest';
import { parseReaBundle, runRea } from './rea-cdp.js';

const bundle = {
  capture: { scripts_observed: 1, scripts_analyzed: 1 },
  observations: { endpoints: [{ value: '/api/export' }], routes: [],
    chunks: { nodes: [{ url: 'https://fixture.invalid/script?id=1' }] },
    source_maps: { status: 'unavailable', processed: 1, items: [{ status: 'fetch_failed', artifact: null }] } },
  inferences: [], limitations: [],
};
describe('REA integration result contract', () => {
  it.each([null, [], {}, { ok: false, error: 'failed' }, { normalized_result: {} }, { capture: { scripts_observed: -1 }, observations: {} }])('rejects invalid or failed results (%j)', value => {
    expect(parseReaBundle(JSON.stringify(value)).ok).toBe(false);
  });
  it.each([bundle, { normalized_result: bundle }, { ok: true, data: { normalized_result: bundle } }])('accepts supported result envelopes without inventing source-map coverage', value => {
    const result = parseReaBundle(JSON.stringify(value));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.scriptUrls).toEqual(['https://fixture.invalid/script?id=1']);
      expect(result.value.apiPaths).toEqual(['/api/export']);
      expect(result.value.sourceMapsAvailable).toBe(false);
    }
  });
  it('rejects a subprocess that writes JSON then exits unsuccessfully', async () => {
    const result = await runRea([process.execPath, '-e', "process.stdout.write('{}');process.exitCode=1"], [], 3000);
    expect(result.ok).toBe(false);
  });
  it('reports executable launch failures', async () => {
    expect((await runRea(['missing-rea-fixture-command'], [], 1000)).ok).toBe(false);
  });
  it('preserves REA endpoint source locations and resolved dependency evidence', () => {
    const result = parseReaBundle(JSON.stringify({ ...bundle, observations: { ...bundle.observations,
      endpoints: [{ value: '/api/search', mechanism: 'fetch_literal', location: { script_key: 'main', line: 12, column: 0 } }],
      chunks: { nodes: [{ script_key: 'main', url: 'https://site.invalid/_next/main.js' }], edges: [{ from_script_key: 'main', resolved_url: 'https://site.invalid/shared.js' }] },
    } }), 'https://site.invalid/page');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.scriptDetails[0]?.calls[0]).toMatchObject({ target: 'https://site.invalid/api/search', source: 'https://site.invalid/_next/main.js', line: 12, evidence: 'code' });
      expect(result.value.scriptDetails[0]?.imports).toEqual(['https://site.invalid/shared.js']);
    }
  });
});
