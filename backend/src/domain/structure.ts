/** Website understanding is separate from access/security findings. */
export interface SiteCall {
  readonly kind: 'http' | 'table' | 'rpc' | 'storage';
  readonly target: string;
  readonly method: string | null;
  readonly status: number | null;
  readonly evidence: 'network' | 'code';
  readonly producer: 'browser' | 'rea' | 'literal';
  readonly source: string | null;
  readonly line: number | null;
  readonly queryParameters: readonly string[];
  readonly mechanism: string;
  /** Derived from URL/header metadata; distinct from whether the request was observed. */
  readonly purpose?: 'api' | 'page-data' | 'telemetry' | 'request';
  readonly prefetch?: boolean;
  readonly pageUrl?: string;
}

export interface ScriptStructure {
  readonly url: string;
  readonly calls: readonly SiteCall[];
  readonly imports: readonly string[];
  readonly modules: readonly string[];
  readonly limitations: readonly string[];
}

export interface PageStructure {
  readonly url: string;
  readonly title: string | null;
  readonly status: number | null;
  readonly capture: 'html' | 'browser' | 'unavailable';
  readonly scripts: readonly string[];
  readonly links: readonly string[];
  readonly forms: readonly { action: string; method: string }[];
  readonly calls: readonly SiteCall[];
  readonly limitations: readonly string[];
}

export interface SiteStructure {
  readonly pages: readonly PageStructure[];
  readonly scripts: readonly ScriptStructure[];
  /** References, not a verified route registry. */
  readonly routeReferences: readonly string[];
  readonly technologies: readonly { name: string; basis: string }[];
  readonly insights: readonly { title: string; detail: string }[];
  readonly limitations: readonly string[];
}
