import { describe, expect, it } from 'vitest';
import { assessSensitivity, severityForReadable } from './classify.js';
import type { TableInfo } from '../../domain/schema.js';

const table = (name: string, cols: string[]): TableInfo => ({
  name,
  methods: ['GET'],
  columns: cols.map((c) => ({ name: c, type: 'string' })),
});

describe('assessSensitivity', () => {
  it('flags the classic profiles/full_name leak (column + table-name signal)', () => {
    const a = assessSensitivity(table('profiles', ['id', 'full_name', 'avatar_url']));
    expect(a.matches.map((m) => m.column)).toContain('full_name');
    // The table name "profiles" is itself a direct-identifier signal and
    // outranks the "name" column match.
    expect(a.nameLabel).toBe('direct-identifier');
    expect(a.topLabel).toBe('direct-identifier');
  });

  it('infers sensitivity from the table name even with no columns known', () => {
    const a = assessSensitivity(table('customers', []));
    expect(a.matches).toHaveLength(0);
    expect(a.topLabel).toBe('direct-identifier');
  });

  it('weights credentials above names when both present', () => {
    const a = assessSensitivity(table('users', ['full_name', 'password_hash']));
    expect(a.topLabel).toBe('credential');
  });

  it('returns no top label for clearly non-sensitive columns', () => {
    const a = assessSensitivity(table('products', ['id', 'price', 'sku']));
    expect(a.topLabel).toBeNull();
  });
});

describe('severityForReadable', () => {
  it('keeps populated names informational without sample evidence', () => {
    const a = assessSensitivity(table('profiles', ['id', 'full_name']));
    expect(severityForReadable(a, 1200)).toBe('info');
  });

  it('does not infer a credential leak from schema names', () => {
    const a = assessSensitivity(table('tokens', ['access_token']));
    expect(severityForReadable(a, 0)).toBe('info');
  });

  it('rates an empty non-sensitive readable table as info', () => {
    const a = assessSensitivity(table('config', ['key', 'value']));
    expect(severityForReadable(a, 0)).toBe('info');
  });
});
