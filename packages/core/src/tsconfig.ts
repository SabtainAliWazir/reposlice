import ts from 'typescript';
import { normalizePosixPath } from './ignore.js';
import type { VirtualFile } from './types.js';

export interface WorkspaceAlias {
  packageName: string;
  packageRoot: string; // POSIX directory of the workspace package
  entryCandidates: string[]; // POSIX paths relative to repo root
}

export interface ProjectPathConfig {
  baseUrl: string; // POSIX dir relative to repo root ("" for root)
  paths: Record<string, string[]>;
  workspaceAliases: WorkspaceAlias[];
}

function dirnamePosix(p: string): string {
  const idx = p.lastIndexOf('/');
  return idx === -1 ? '' : p.slice(0, idx);
}

export function joinPosix(...parts: string[]): string {
  const segments: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const seg of part.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        segments.pop();
      } else {
        segments.push(seg);
      }
    }
  }
  return segments.join('/');
}

interface RawTsConfig {
  extends?: string;
  compilerOptions?: {
    baseUrl?: string;
    paths?: Record<string, string[]>;
  };
}

function readTsConfigChain(
  configPath: string,
  fileMap: Map<string, VirtualFile>,
  visited = new Set<string>(),
): { baseUrl?: string; paths: Record<string, string[]> } {
  const norm = normalizePosixPath(configPath);
  if (visited.has(norm)) return { paths: {} };
  visited.add(norm);

  const file = fileMap.get(norm);
  if (!file) return { paths: {} };

  const parsed = ts.parseConfigFileTextToJson(norm, file.content);
  const raw = (parsed.config ?? {}) as RawTsConfig;
  const configDir = dirnamePosix(norm);

  let inherited: { baseUrl?: string; paths: Record<string, string[]> } = { paths: {} };
  if (typeof raw.extends === 'string' && raw.extends.startsWith('.')) {
    const extTarget = raw.extends.endsWith('.json') ? raw.extends : `${raw.extends}.json`;
    inherited = readTsConfigChain(joinPosix(configDir, extTarget), fileMap, visited);
  }

  const baseUrl =
    raw.compilerOptions?.baseUrl !== undefined
      ? joinPosix(configDir, raw.compilerOptions.baseUrl)
      : inherited.baseUrl;

  const ownPaths: Record<string, string[]> = {};
  const pathBase = baseUrl ?? configDir;
  if (raw.compilerOptions?.paths) {
    for (const [pattern, targets] of Object.entries(raw.compilerOptions.paths)) {
      ownPaths[pattern] = targets.map((t) => joinPosix(pathBase, t));
    }
  }

  return {
    baseUrl,
    paths: { ...inherited.paths, ...ownPaths },
  };
}

function collectExportTargets(
  pkgDir: string,
  pkgJson: Record<string, unknown>,
): string[] {
  const candidates: string[] = [];
  const pushCandidate = (rel: unknown) => {
    if (typeof rel === 'string') {
      candidates.push(joinPosix(pkgDir, rel));
    }
  };

  // Prefer source entry points when present in monorepos
  candidates.push(joinPosix(pkgDir, 'src/index.ts'));
  candidates.push(joinPosix(pkgDir, 'src/index.tsx'));
  candidates.push(joinPosix(pkgDir, 'src/index.js'));

  const exportsField = pkgJson.exports;
  if (typeof exportsField === 'string') {
    pushCandidate(exportsField);
  } else if (exportsField && typeof exportsField === 'object') {
    const rootExport = (exportsField as Record<string, unknown>)['.'];
    if (typeof rootExport === 'string') {
      pushCandidate(rootExport);
    } else if (rootExport && typeof rootExport === 'object') {
      const rec = rootExport as Record<string, unknown>;
      pushCandidate(rec.source);
      pushCandidate(rec.types);
      pushCandidate(rec.import);
      pushCandidate(rec.default);
    }
  }

  pushCandidate(pkgJson.source);
  pushCandidate(pkgJson.module);
  pushCandidate(pkgJson.main);
  candidates.push(joinPosix(pkgDir, 'index.ts'));
  candidates.push(joinPosix(pkgDir, 'index.js'));

  return Array.from(new Set(candidates));
}

export function loadProjectPathConfig(fileMap: Map<string, VirtualFile>): ProjectPathConfig {
  let mergedBaseUrl = '';
  const mergedPaths: Record<string, string[]> = {};

  // Check root and common sub-configs (apps/*, packages/*)
  const configFiles = Array.from(fileMap.keys())
    .filter((p) => /(?:^|\/)(?:tsconfig|jsconfig)(?:\.[^/]+)?\.json$/.test(p))
    .sort((a, b) => a.split('/').length - b.split('/').length);

  for (const cfgPath of configFiles) {
    const resolved = readTsConfigChain(cfgPath, fileMap);
    if (!mergedBaseUrl && resolved.baseUrl !== undefined) {
      mergedBaseUrl = resolved.baseUrl;
    }
    for (const [k, v] of Object.entries(resolved.paths)) {
      if (!mergedPaths[k]) {
        mergedPaths[k] = v;
      }
    }
  }

  const workspaceAliases: WorkspaceAlias[] = [];
  for (const [path, vf] of fileMap.entries()) {
    if (path === 'package.json' || !path.endsWith('/package.json')) continue;
    try {
      const parsed = JSON.parse(vf.content) as Record<string, unknown>;
      if (typeof parsed.name === 'string' && parsed.name.length > 0) {
        const pkgDir = dirnamePosix(path);
        workspaceAliases.push({
          packageName: parsed.name,
          packageRoot: pkgDir,
          entryCandidates: collectExportTargets(pkgDir, parsed),
        });
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  return {
    baseUrl: mergedBaseUrl,
    paths: mergedPaths,
    workspaceAliases,
  };
}
