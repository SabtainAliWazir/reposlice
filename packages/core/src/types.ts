export type OutputFormat = 'xml' | 'markdown' | 'json';

export interface VirtualFile {
  /** POSIX path relative to repository root (e.g. "src/auth/login.ts") */
  path: string;
  content: string;
  sizeBytes?: number;
}

export interface ModelPreset {
  id: string;
  name: string;
  provider: string;
  contextLimit: number;
  recommendedBudget: number;
  note: string;
}

export interface SliceOptions {
  /** Entry file paths (relative POSIX paths). When omitted or empty, packs the filtered repo up to budget. */
  entries?: string[];
  /** Maximum BFS import depth from entry files (default: 2). */
  depth?: number;
  /** Hard cap in estimated tokens. Graph expansion stops before exceeding this cap. */
  budget?: number;
  /** Follow selective named re-exports through barrel index files without pulling unrelated exports (default: true). */
  smartBarrels?: boolean;
  /** Include type-only imports (`import type ...`) in the dependency graph (default: true). */
  includeTypes?: boolean;
  /** Include dynamic `import('...')` edges (default: true). */
  includeDynamic?: boolean;
  /** Redact common API keys / secrets in output (default: true). */
  redactSecrets?: boolean;
  /** Output serialization format (default: 'xml'). */
  format?: OutputFormat;
  /** Extra gitignore-style patterns to exclude. */
  customIgnore?: string[];
  /** Optional custom instruction header added to XML/Markdown output. */
  instruction?: string;
}

export type SkipReason =
  | 'ignored'
  | 'binary'
  | 'depth_limit'
  | 'budget_exceeded'
  | 'unreached';

export interface SkippedFile {
  path: string;
  reason: SkipReason;
  estimatedTokens: number;
  depth?: number;
}

export interface PackedFile {
  path: string;
  content: string;
  estimatedTokens: number;
  depth: number;
  redactions: number;
  /** Paths that directly imported or re-exported this file during slicing. */
  importedBy: string[];
}

export interface SliceStats {
  mode: 'slice' | 'full';
  totalRepoFiles: number;
  totalRepoTokensEst: number;
  includedFiles: number;
  includedTokensEst: number;
  reductionPercent: number;
  totalRedactions: number;
  hitBudgetCap: boolean;
  budget?: number;
  depth: number;
}

export interface SliceResult {
  files: PackedFile[];
  skipped: SkippedFile[];
  stats: SliceStats;
  tree: string;
  output: string;
  warnings: string[];
}
