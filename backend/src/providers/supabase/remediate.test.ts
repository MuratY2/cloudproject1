import { describe, expect, it } from 'vitest';
import { assessSensitivity } from './classify.js';
import { buildFixSql, buildReproduction } from './remediate.js';
import type { TableInfo } from '../../domain/schema.js';

const profiles: TableInfo = {
  name: 'profiles',
  methods: ['GET'],
  columns: [
    { name: 'id', type: 'string' },
    { name: 'user_id', type: 'string' },
    { name: 'full_name', type: 'string' },
    { name: 'avatar_url', type: 'string' },
  ],
};

describe('buildFixSql', () => {
  it('enables RLS and scopes reads to the owner when an owner column exists', () => {
    const sql = buildFixSql(profiles, assessSensitivity(profiles));
    expect(sql).toContain('ALTER TABLE public."profiles" ENABLE ROW LEVEL SECURITY;');
    expect(sql).toContain('(SELECT auth.uid()) = "user_id"');
    expect(sql).toContain('REVOKE SELECT ON TABLE public."profiles" FROM PUBLIC, anon;');
  });

  it('does not generate privilege-bypassing functions or guesses about safe public columns', () => {
    const sql = buildFixSql(profiles, assessSensitivity(profiles));
    expect(sql).not.toContain('CREATE OR REPLACE FUNCTION');
    expect(sql).not.toContain('RETURNS TABLE');
    expect(sql).not.toMatch(/^CREATE POLICY/m);
    expect(sql).toContain('Existing policies are unknown');
  });
});

describe('buildReproduction', () => {
  it('does not put a publishable key in an invalid bearer header or inline its value', () => {
    const key = 'sb_publishable_fixture_public_key_123456';
    const repro = buildReproduction('https://fixture.supabase.co', key, 'profiles');
    expect(repro).not.toContain('Authorization:');
    expect(repro).not.toContain(key);
  });
  it('produces a count-only read that returns no rows', () => {
    const repro = buildReproduction('https://x.supabase.co', 'anon', 'profiles');
    expect(repro).toContain('limit=0');
    expect(repro).toContain('count=exact');
    expect(repro).not.toContain('select=*&limit=100');
  });
});
