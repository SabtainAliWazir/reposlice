import { execFileSync } from 'node:child_process';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { createIgnoreFilter, normalizePosixPath, type VirtualFile } from '@reposlice/core';

const MAX_FILE_BYTES = 1_500_000;
const FAST_SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.pnpm-store',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.turbo',
  'coverage',
]);

export async function loadDirectoryFiles(rootDir: string): Promise<VirtualFile[]> {
  const absRoot = path.resolve(rootDir);
  const files: VirtualFile[] = [];

  // Read root .gitignore first if present to prune directory traversal early
  let rootGitignore = '';
  try {
    rootGitignore = await readFile(path.join(absRoot, '.gitignore'), 'utf8');
  } catch {
    // No root .gitignore
  }
  const earlyFilter = createIgnoreFilter(rootGitignore ? [rootGitignore] : []);

  async function walk(currentDir: string): Promise<void> {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = normalizePosixPath(path.relative(absRoot, fullPath));

      if (entry.isDirectory()) {
        if (FAST_SKIP_DIRS.has(entry.name)) continue;
        if (earlyFilter.isIgnored(`${relPosix}/`)) continue;
        await walk(fullPath);
      } else if (entry.isFile()) {
        if (earlyFilter.isIgnored(relPosix)) continue;
        try {
          const info = await stat(fullPath);
          if (info.size > MAX_FILE_BYTES) continue;
          const content = await readFile(fullPath, 'utf8');
          files.push({
            path: relPosix,
            content,
            sizeBytes: info.size,
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  await walk(absRoot);
  return files;
}

function runGitLines(cwd: string, args: string[]): string[] {
  const out = execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return out
    .split(/\r?\n/)
    .map((line) => normalizePosixPath(line.trim()))
    .filter(Boolean);
}

export function getGitDiffEntries(rootDir: string, baseRef?: string): string[] {
  const absRoot = path.resolve(rootDir);
  const gitRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: absRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();

  const changed = new Set<string>();

  if (baseRef) {
    for (const f of runGitLines(gitRoot, ['diff', '--name-only', `${baseRef}...HEAD`])) {
      changed.add(f);
    }
  }
  // Always include working tree + staged + untracked files
  for (const f of runGitLines(gitRoot, ['diff', '--name-only'])) {
    changed.add(f);
  }
  for (const f of runGitLines(gitRoot, ['diff', '--cached', '--name-only'])) {
    changed.add(f);
  }
  for (const f of runGitLines(gitRoot, ['ls-files', '--others', '--exclude-standard'])) {
    changed.add(f);
  }

  // Convert paths relative to absRoot if targetDir is a subdirectory of gitRoot
  const relFromGitRoot = normalizePosixPath(path.relative(gitRoot, absRoot));
  const results: string[] = [];

  for (const fileFromGitRoot of changed) {
    if (!relFromGitRoot) {
      results.push(fileFromGitRoot);
    } else if (fileFromGitRoot.startsWith(`${relFromGitRoot}/`)) {
      results.push(fileFromGitRoot.slice(relFromGitRoot.length + 1));
    }
  }

  return results;
}
