import ts from 'typescript';
import { joinPosix, type ProjectPathConfig } from './tsconfig.js';
import type { VirtualFile } from './types.js';

export const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
]);

const PROBABLE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

export interface ParsedImport {
  specifier: string;
  /** Specific imported binding names (or '*' for namespace/side-effect/dynamic). */
  names: string[] | '*';
  isTypeOnly: boolean;
  isDynamic: boolean;
}

export interface ParsedReExport {
  specifier: string;
  /** Maps exported symbol name -> original name in target module, or '*' for `export *`. */
  exports: Map<string, string> | '*';
  isTypeOnly: boolean;
}

export interface ParsedModule {
  imports: ParsedImport[];
  reExports: ParsedReExport[];
  /** True if the module declares functions/classes/variables/default export of its own. */
  hasOwnDeclarations: boolean;
}

export function isCodeFile(posixPath: string): boolean {
  const dotIdx = posixPath.lastIndexOf('.');
  if (dotIdx === -1) return false;
  return CODE_EXTENSIONS.has(posixPath.slice(dotIdx).toLowerCase());
}

function getScriptKind(posixPath: string): ts.ScriptKind {
  const lower = posixPath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

/**
 * Parses a TypeScript/JavaScript source file with the official TypeScript AST
 * to accurately extract ESM imports, barrel re-exports, dynamic imports, and CommonJS requires.
 */
export function parseModuleDependencies(posixPath: string, content: string): ParsedModule {
  const sourceFile = ts.createSourceFile(
    posixPath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(posixPath),
  );

  const imports: ParsedImport[] = [];
  const reExports: ParsedReExport[] = [];
  let hasOwnDeclarations = false;

  for (const stmt of sourceFile.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const specifier = stmt.moduleSpecifier.text;
      const clause = stmt.importClause;
      if (!clause) {
        imports.push({ specifier, names: '*', isTypeOnly: false, isDynamic: false });
        continue;
      }

      const isTypeOnly = Boolean(clause.isTypeOnly);
      const names: string[] = [];

      if (clause.name) {
        names.push('default');
      }
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          imports.push({ specifier, names: '*', isTypeOnly, isDynamic: false });
          continue;
        }
        if (ts.isNamedImports(clause.namedBindings)) {
          for (const el of clause.namedBindings.elements) {
            names.push((el.propertyName ?? el.name).text);
          }
        }
      }

      imports.push({
        specifier,
        names: names.length > 0 ? names : '*',
        isTypeOnly,
        isDynamic: false,
      });
      continue;
    }

    if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const specifier = stmt.moduleSpecifier.text;
      const isTypeOnly = Boolean(stmt.isTypeOnly);

      if (!stmt.exportClause) {
        reExports.push({ specifier, exports: '*', isTypeOnly });
      } else if (ts.isNamespaceExport(stmt.exportClause)) {
        const map = new Map<string, string>();
        map.set(stmt.exportClause.name.text, '*');
        reExports.push({ specifier, exports: map, isTypeOnly });
      } else if (ts.isNamedExports(stmt.exportClause)) {
        const map = new Map<string, string>();
        for (const el of stmt.exportClause.elements) {
          const exportedName = el.name.text;
          const originalName = (el.propertyName ?? el.name).text;
          map.set(exportedName, originalName);
        }
        reExports.push({ specifier, exports: map, isTypeOnly });
      }
      continue;
    }

    // Any statement that isn't an import/re-export indicates own declarations or logic
    hasOwnDeclarations = true;
  }

  // Walk AST for dynamic `import('...')` and `require('...')`
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const firstArg = node.arguments[0];
      if (ts.isStringLiteral(firstArg)) {
        if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
          imports.push({
            specifier: firstArg.text,
            names: '*',
            isTypeOnly: false,
            isDynamic: true,
          });
        } else if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
          imports.push({
            specifier: firstArg.text,
            names: '*',
            isTypeOnly: false,
            isDynamic: false,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { imports, reExports, hasOwnDeclarations };
}

function probeFileInMap(candidate: string, fileMap: Map<string, VirtualFile>): string | undefined {
  if (fileMap.has(candidate)) return candidate;

  // Handle TypeScript NodeNext `.js` / `.jsx` / `.mjs` / `.cjs` import specifiers pointing to `.ts` sources
  const extMatch = /\.(m|c)?jsx?$/.exec(candidate);
  if (extMatch) {
    const stem = candidate.slice(0, extMatch.index);
    const prefix = extMatch[1] ?? '';
    const tsCandidates = candidate.endsWith('x')
      ? [`${stem}.tsx`, `${stem}.ts`]
      : [`${stem}.${prefix}ts`, `${stem}.tsx`, `${stem}.ts`];
    for (const alt of tsCandidates) {
      if (fileMap.has(alt)) return alt;
    }
  }

  // Probe extensions
  for (const ext of PROBABLE_EXTENSIONS) {
    const withExt = `${candidate}${ext}`;
    if (fileMap.has(withExt)) return withExt;
  }

  // Probe index files
  for (const ext of PROBABLE_EXTENSIONS) {
    const indexPath = `${candidate}/index${ext}`;
    if (fileMap.has(indexPath)) return indexPath;
  }

  return undefined;
}

function matchTsPathPattern(pattern: string, specifier: string): string | undefined {
  const starIdx = pattern.indexOf('*');
  if (starIdx === -1) {
    return pattern === specifier ? '' : undefined;
  }
  const prefix = pattern.slice(0, starIdx);
  const suffix = pattern.slice(starIdx + 1);
  if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
    return specifier.slice(prefix.length, specifier.length - suffix.length);
  }
  return undefined;
}

export function resolveModuleSpecifier(
  fromFile: string,
  specifier: string,
  fileMap: Map<string, VirtualFile>,
  pathConfig: ProjectPathConfig,
): string | undefined {
  if (!specifier) return undefined;

  // 1. Relative imports
  if (specifier.startsWith('.')) {
    const lastSlash = fromFile.lastIndexOf('/');
    const dir = lastSlash === -1 ? '' : fromFile.slice(0, lastSlash);
    const joined = joinPosix(dir, specifier);
    return probeFileInMap(joined, fileMap);
  }

  // 2. tsconfig.json `paths` aliases (e.g. `@/utils/hash`)
  for (const [pattern, targets] of Object.entries(pathConfig.paths)) {
    const wildcardMatch = matchTsPathPattern(pattern, specifier);
    if (wildcardMatch !== undefined) {
      for (const target of targets) {
        const replaced = target.includes('*')
          ? target.replace('*', wildcardMatch)
          : target;
        const hit = probeFileInMap(replaced, fileMap);
        if (hit) return hit;
      }
    }
  }

  // 3. Monorepo workspace package aliases (e.g. `@reposlice/core` or `@acme/ui/button`)
  for (const alias of pathConfig.workspaceAliases) {
    if (specifier === alias.packageName) {
      for (const candidate of alias.entryCandidates) {
        const hit = probeFileInMap(candidate, fileMap);
        if (hit) return hit;
      }
    } else if (specifier.startsWith(`${alias.packageName}/`)) {
      const subPath = specifier.slice(alias.packageName.length + 1);
      const hit =
        probeFileInMap(joinPosix(alias.packageRoot, 'src', subPath), fileMap) ??
        probeFileInMap(joinPosix(alias.packageRoot, subPath), fileMap);
      if (hit) return hit;
    }
  }

  // 4. tsconfig.json `baseUrl` fallback (non-node_modules local paths)
  if (pathConfig.baseUrl) {
    const baseCandidate = joinPosix(pathConfig.baseUrl, specifier);
    const hit = probeFileInMap(baseCandidate, fileMap);
    if (hit) return hit;
  }

  return undefined;
}

export interface DependencyEdge {
  targetPath: string;
  requestedNames: string[] | '*';
}

/**
 * Resolves the outbound local dependency edges for a file.
 * When `requestedNames` is provided (from a caller importing specific symbols through a barrel),
 * only matching re-exports are followed instead of pulling every module in the barrel.
 */
export function resolveFileEdges(
  filePath: string,
  parsed: ParsedModule,
  fileMap: Map<string, VirtualFile>,
  pathConfig: ProjectPathConfig,
  options: {
    smartBarrels: boolean;
    includeTypes: boolean;
    includeDynamic: boolean;
    requestedNames?: string[] | '*';
  },
): DependencyEdge[] {
  const edges = new Map<string, Set<string> | '*'>();

  const addEdge = (target: string, names: string[] | '*') => {
    if (target === filePath) return;
    const existing = edges.get(target);
    if (existing === '*' || names === '*') {
      edges.set(target, '*');
      return;
    }
    const set = existing ?? new Set<string>();
    for (const n of names) set.add(n);
    edges.set(target, set);
  };

  // Standard imports inside this file
  for (const imp of parsed.imports) {
    if (!options.includeTypes && imp.isTypeOnly) continue;
    if (!options.includeDynamic && imp.isDynamic) continue;

    const target = resolveModuleSpecifier(filePath, imp.specifier, fileMap, pathConfig);
    if (target) {
      addEdge(target, imp.names);
    }
  }

  // Re-exports (barrel files)
  const wanted = options.requestedNames;
  for (const reExp of parsed.reExports) {
    if (!options.includeTypes && reExp.isTypeOnly) continue;

    const target = resolveModuleSpecifier(filePath, reExp.specifier, fileMap, pathConfig);
    if (!target) continue;

    if (!options.smartBarrels || !wanted || wanted === '*' || reExp.exports === '*') {
      addEdge(target, '*');
      continue;
    }

    // Selective barrel matching: only forward symbols actually requested by caller!
    const matchedOrigNames: string[] = [];
    for (const reqName of wanted) {
      const origName = reExp.exports.get(reqName);
      if (origName) {
        matchedOrigNames.push(origName);
      }
    }
    if (matchedOrigNames.length > 0) {
      addEdge(
        target,
        matchedOrigNames.includes('*') ? '*' : matchedOrigNames,
      );
    }
  }

  return Array.from(edges.entries()).map(([targetPath, names]) => ({
    targetPath,
    requestedNames: names === '*' ? '*' : Array.from(names),
  }));
}
