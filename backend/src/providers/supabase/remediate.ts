import type { TableInfo } from '../../domain/schema.js';
import type { SensitivityAssessment } from './classify.js';

const identifier = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** Conservative closure, not inferred public-column grants or an automatic migration. */
export function buildFixSql(table: TableInfo, _assessment: SensitivityAssessment): string {
  const name = `public.${identifier(table.name)}`;
  const owner = table.columns.find(c => /^(user_id|owner_id|profile_id|created_by)$/i.test(c.name));
  return [
    '-- Review whether anonymous reads are intended before applying. This may break public features.',
    '-- Existing policies are unknown. Enabling RLS does not remove permissive policies.',
    `ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`,
    `REVOKE SELECT ON TABLE ${name} FROM PUBLIC, anon;`,
    '-- Audit existing grants, role memberships, policies, views, and RPC functions separately.',
    '-- Do not create a SECURITY DEFINER function from column-name sensitivity guesses.',
    ...(owner ? [
      '-- Optional owner-read example, ONLY after reviewing existing authenticated policies and the owner column type:',
      `-- CREATE POLICY ${identifier(`${table.name}_select_own`)} ON ${name}`,
      '--   FOR SELECT TO authenticated',
      `--   USING ((SELECT auth.uid()) = ${identifier(owner.name)});`,
      '-- Grant authenticated SELECT separately only if required and policies have been reviewed.',
    ] : ['-- No owner column identified. Define application-specific authenticated policies deliberately.']),
  ].join('\n');
}

export function buildReproduction(restUrl: string, anonKey: string, table: string): string {
  const url = `${restUrl}/rest/v1/${encodeURIComponent(table)}?select=*&limit=0`;
  return [
    '# Bash: set SUPABASE_ANON_KEY to the public key used for this scan.',
    '# Count-only; no row values returned.',
    'curl -sS -o /dev/null -D - \\',
    `  '${url.replace(/'/g, "'\\''")}' \\`,
    '  -H "apikey: $SUPABASE_ANON_KEY" \\',
    ...(!anonKey.startsWith('sb_publishable_') ? ['  -H "Authorization: Bearer $SUPABASE_ANON_KEY" \\'] : []),
    '  -H "Prefer: count=exact" -H "Range: 0-0" -H "Range-Unit: items"',
    '# A positive exact Content-Range total confirms visible rows. Missing counts are inconclusive.',
  ].join('\n');
}
