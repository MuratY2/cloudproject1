import type { ColumnInfo, TableInfo } from '../../domain/schema.js';
import type { Severity } from '../../domain/finding.js';

/**
 * Sensitivity heuristics. These are INFERENCES from column names/types, not
 * facts about the data — a column called "name" might be a product name. The
 * caller sees which columns drove a severity bump and verifies. We never read
 * row values to make this call.
 */

interface SensitivityRule {
  readonly label: string;
  readonly pattern: RegExp;
}

const SENSITIVE_RULES: readonly SensitivityRule[] = [
  { label: 'credential', pattern: /(password|passwd|secret|token|api[_-]?key|private[_-]?key|session|refresh)/i },
  { label: 'direct-identifier', pattern: /(email|e[_-]?mail|phone|mobile|msisdn|ssn|tckn|national[_-]?id|passport|tax[_-]?id)/i },
  { label: 'name', pattern: /(full[_-]?name|first[_-]?name|last[_-]?name|surname|given[_-]?name|\bname\b|display[_-]?name)/i },
  { label: 'location', pattern: /(address|street|zip|postal|lat(itude)?|lon(gitude)?|lng|geo)/i },
  { label: 'financial', pattern: /(iban|card|credit|cvv|account[_-]?no|balance|salary)/i },
  { label: 'dob', pattern: /(birth|dob|date[_-]?of[_-]?birth)/i },
  { label: 'auth-link', pattern: /(auth|user[_-]?id|owner[_-]?id|created[_-]?by)/i },
];

export interface SensitivityAssessment {
  /** Columns matched, with the rule label that matched. */
  readonly matches: readonly { column: string; label: string }[];
  /** Category inferred from the table name alone (used when columns are unknown). */
  readonly nameLabel: string | null;
  /** Highest-weight category over columns + table name, or null. */
  readonly topLabel: string | null;
}

/** Tables whose very name implies they hold personal/sensitive data. */
const TABLE_NAME_RULES: readonly { label: string; pattern: RegExp }[] = [
  { label: 'credential', pattern: /(secret|token|credential|session|api[_-]?key)/i },
  { label: 'financial', pattern: /(payment|invoice|order|transaction|billing|card|subscription)/i },
  { label: 'direct-identifier', pattern: /(profile|user|account|member|customer|patient|student|employee|person|contact|subscriber|applicant|candidate)/i },
  { label: 'name', pattern: /(^|_)(people|names?)($|_)/i },
];

function classifyTableName(name: string): string | null {
  for (const rule of TABLE_NAME_RULES) {
    if (rule.pattern.test(name)) return rule.label;
  }
  return null;
}

export function assessSensitivity(table: TableInfo): SensitivityAssessment {
  const matches: { column: string; label: string }[] = [];
  for (const col of table.columns) {
    const label = classifyColumn(col);
    if (label) matches.push({ column: col.name, label });
  }
  const nameLabel = classifyTableName(table.name);
  const topLabel = weightedTop([...matches.map((m) => m.label), ...(nameLabel ? [nameLabel] : [])]);
  return { matches, nameLabel, topLabel };
}

function classifyColumn(col: ColumnInfo): string | null {
  for (const rule of SENSITIVE_RULES) {
    if (rule.pattern.test(col.name)) return rule.label;
  }
  return null;
}

const LABEL_WEIGHT: Record<string, number> = {
  credential: 5,
  financial: 4,
  'direct-identifier': 4,
  dob: 3,
  location: 3,
  name: 2,
  'auth-link': 1,
};

function weightedTop(labels: readonly string[]): string | null {
  let best: string | null = null;
  let bestWeight = -1;
  for (const label of labels) {
    const weight = LABEL_WEIGHT[label] ?? 0;
    if (weight > bestWeight) {
      bestWeight = weight;
      best = label;
    }
  }
  return best;
}

/**
 * Severity for a table confirmed readable by the anon role.
 * Readability is the OBSERVATION; the sensitivity bump is the INFERENCE.
 */
export function severityForReadable(assessment: SensitivityAssessment, rowCount: number | null): Severity {
  // Schema and counts establish availability, never content sensitivity or intent.
  void assessment; void rowCount;
  return 'info';
}
