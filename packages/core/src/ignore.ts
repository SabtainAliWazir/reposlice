import ignoreModule from 'ignore';

// Handle both ESM default export and CJS interop across Node/Vite
const createIgnore =
  typeof ignoreModule === 'function'
    ? ignoreModule
    : (ignoreModule as unknown as { default: typeof ignoreModule }).default;

export const DEFAULT_IGNORE_PATTERNS: string[] = [
  '.git/',
  'node_modules/',
  '.pnpm-store/',
  'dist/',
  'build/',
  'out/',
  '.next/',
  '.nuxt/',
  '.svelte-kit/',
  '.turbo/',
  '.cache/',
  'coverage/',
  '.nyc_output/',
  '*.tsbuildinfo',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'bun.lock',
  '.DS_Store',
  'Thumbs.db',
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.png',
  '*.jpg',
  '*.jpeg',
  '*.gif',
  '*.webp',
  '*.ico',
  '*.svg',
  '*.woff',
  '*.woff2',
  '*.ttf',
  '*.eot',
  '*.mp4',
  '*.webm',
  '*.mp3',
  '*.wav',
  '*.pdf',
  '*.zip',
  '*.tar',
  '*.gz',
  '*.7z',
  '*.exe',
  '*.dll',
  '*.so',
  '*.dylib',
  '*.wasm',
  '*.sqlite',
  '*.db',
];

export function normalizePosixPath(inputPath: string): string {
  return inputPath
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '')
    .replace(/\/+/g, '/');
}

export function isLikelyBinary(content: string): boolean {
  if (!content) return false;
  const sample = content.slice(0, 4096);
  let suspicious = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code === 0) return true;
    // Control chars other than tab, LF, CR
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
      suspicious++;
    }
  }
  return suspicious / sample.length > 0.05;
}

export interface IgnoreFilter {
  isIgnored: (posixPath: string) => boolean;
}

export function createIgnoreFilter(
  gitignoreContents: string[] = [],
  customPatterns: string[] = [],
): IgnoreFilter {
  const ig = createIgnore();
  ig.add(DEFAULT_IGNORE_PATTERNS);

  for (const raw of gitignoreContents) {
    if (!raw) continue;
    const lines = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith('#'));
    if (lines.length > 0) {
      ig.add(lines);
    }
  }

  if (customPatterns.length > 0) {
    ig.add(customPatterns);
  }

  return {
    isIgnored(posixPath: string): boolean {
      const normalized = normalizePosixPath(posixPath);
      if (!normalized) return false;
      return ig.ignores(normalized);
    },
  };
}
