/**
 * Introspected PostgREST schema. This is the owning representation of "what
 * tables and columns the API advertises"; downstream code uses these parsed
 * facts rather than re-reading the raw OpenAPI document.
 */

export interface ColumnInfo {
  readonly name: string;
  /** Declared type from the OpenAPI definition, preserved verbatim. */
  readonly type: string;
  readonly format?: string;
  readonly description?: string;
}

export interface TableInfo {
  readonly name: string;
  readonly columns: readonly ColumnInfo[];
  /** HTTP verbs PostgREST advertises for this table's path (observation). */
  readonly methods: readonly string[];
}

export interface IntrospectedSchema {
  readonly tables: readonly TableInfo[];
  /** Advertised function names; never executed by the auditor. */
  readonly rpcs?: readonly string[];
  /** PostgREST/Swagger version string if present, for provenance. */
  readonly apiVersion?: string;
}
