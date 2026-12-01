import { buildAsciiTree, formatSliceOutput } from './formatter.js';
import {
  isCodeFile,
  parseModuleDependencies,
  resolveFileEdges,
  type ParsedModule,
} from './graph.js';
import { createIgnoreFilter, isLikelyBinary, normalizePosixPath } from './ignore.js';
import { redactSecrets } from './redact.js';
import { estimateTokens } from './tokenizer.js';
import { loadProjectPathConfig } from './tsconfig.js';
import type {
  PackedFile,
  SkippedFile,
  SliceOptions,
  SliceResult,
  SliceStats,
  VirtualFile,
} from './types.js';

interface PreparedFile {
  path: string;
  content: string;
  redactions: number;
  estimatedTokens: number;
}

interface QueueNode {
  path: string;
  depth: number;
  importedBy?: string;
  requestedNames?: string[] | '*';
}

export function sliceRepo(rawFiles: VirtualFile[], options: SliceOptions = {}): SliceResult {
  const depthLimit = options.depth ?? 2;
  const budget = options.budget;
  const smartBarrels = options.smartBarrels ?? true;
  const includeTypes = options.includeTypes ?? true;
  const includeDynamic = options.includeDynamic ?? true;
  const shouldRedact = options.redactSecrets ?? true;
  const format = options.format ?? 'xml';

  // Normalize all incoming virtual file paths
  const normalizedInput: VirtualFile[] = [];
  const gitignoreContents: string[] = [];

  for (const rf of rawFiles) {
    const p = normalizePosixPath(rf.path);
    if (!p) continue;
    normalizedInput.push({ ...rf, path: p });
    if (p === '.gitignore' || p.endsWith('/.gitignore')) {
      gitignoreContents.push(rf.content);
    }
  }

  const ignoreFilter = createIgnoreFilter(gitignoreContents, options.customIgnore ?? []);
  const skipped: SkippedFile[] = [];
  const warnings: string[] = [];

  const fileMap = new Map<string, VirtualFile>();
  const preparedMap = new Map<string, PreparedFile>();

  for (const vf of normalizedInput) {
    if (ignoreFilter.isIgnored(vf.path)) {
      skipped.push({ path: vf.path, reason: 'ignored', estimatedTokens: 0 });
      continue;
    }
    if (isLikelyBinary(vf.content)) {
      skipped.push({ path: vf.path, reason: 'binary', estimatedTokens: 0 });
      continue;
    }

    const redaction = shouldRedact
      ? redactSecrets(vf.content)
      : { content: vf.content, redactionCount: 0, findings: [] };

    const est = estimateTokens(redaction.content);
    fileMap.set(vf.path, vf);
    preparedMap.set(vf.path, {
      path: vf.path,
      content: redaction.content,
      redactions: redaction.redactionCount,
      estimatedTokens: est,
    });
  }

  let totalRepoTokensEst = 0;
  for (const pf of preparedMap.values()) {
    totalRepoTokensEst += pf.estimatedTokens;
  }

  const normalizedEntries = (options.entries ?? [])
    .map((e) => normalizePosixPath(e))
    .filter(Boolean);

  const mode: 'slice' | 'full' = normalizedEntries.length > 0 ? 'slice' : 'full';
  const packedFiles: PackedFile[] = [];
  let includedTokensEst = 0;
  let hitBudgetCap = false;

  if (mode === 'full') {
    const sorted = Array.from(preparedMap.values()).sort((a, b) => a.path.localeCompare(b.path));
    for (const pf of sorted) {
      if (budget !== undefined && includedTokensEst + pf.estimatedTokens > budget) {
        hitBudgetCap = true;
        skipped.push({
          path: pf.path,
          reason: 'budget_exceeded',
          estimatedTokens: pf.estimatedTokens,
        });
        continue;
      }
      includedTokensEst += pf.estimatedTokens;
      packedFiles.push({
        path: pf.path,
        content: pf.content,
        estimatedTokens: pf.estimatedTokens,
        depth: 0,
        redactions: pf.redactions,
        importedBy: [],
      });
    }
  } else {
    // Surgical TS/JS import-graph BFS slicing
    const pathConfig = loadProjectPathConfig(fileMap);
    const parsedCache = new Map<string, ParsedModule>();

    const getParsed = (p: string): ParsedModule | undefined => {
      if (!isCodeFile(p)) return undefined;
      let cached = parsedCache.get(p);
      if (!cached) {
        const vf = fileMap.get(p);
        if (!vf) return undefined;
        cached = parseModuleDependencies(p, vf.content);
        parsedCache.set(p, cached);
      }
      return cached;
    };

    const includedByPath = new Map<string, PackedFile>();
    const requestedForFile = new Map<string, Set<string> | '*'>();
    const expandedWith = new Set<string>();
    const skippedSet = new Set<string>();
    const queue: QueueNode[] = [];

    for (const entry of normalizedEntries) {
      if (!preparedMap.has(entry)) {
        warnings.push(`Entry file not found or ignored: ${entry}`);
        continue;
      }
      queue.push({ path: entry, depth: 0, requestedNames: '*' });
    }

    while (queue.length > 0) {
      const node = queue.shift()!;
      const pf = preparedMap.get(node.path);
      if (!pf) continue;

      // Track caller references & requested symbols for smart barrel resolution
      if (node.importedBy) {
        const existingPacked = includedByPath.get(node.path);
        if (existingPacked && !existingPacked.importedBy.includes(node.importedBy)) {
          existingPacked.importedBy.push(node.importedBy);
        }
      }

      const prevReq = requestedForFile.get(node.path);
      let hasNewRequestedSymbols = false;
      if (!prevReq) {
        requestedForFile.set(
          node.path,
          node.requestedNames === '*' || !node.requestedNames
            ? '*'
            : new Set(node.requestedNames),
        );
        hasNewRequestedSymbols = true;
      } else if (prevReq !== '*') {
        if (node.requestedNames === '*' || !node.requestedNames) {
          requestedForFile.set(node.path, '*');
          hasNewRequestedSymbols = true;
        } else {
          for (const n of node.requestedNames) {
            if (!prevReq.has(n)) {
              prevReq.add(n);
              hasNewRequestedSymbols = true;
            }
          }
        }
      }

      if (!includedByPath.has(node.path)) {
        if (
          budget !== undefined &&
          includedTokensEst + pf.estimatedTokens > budget &&
          // Always allow first entry if single file? No, respect hard budget cap strictly unless warn
          !skippedSet.has(node.path)
        ) {
          hitBudgetCap = true;
          skippedSet.add(node.path);
          skipped.push({
            path: node.path,
            reason: 'budget_exceeded',
            estimatedTokens: pf.estimatedTokens,
            depth: node.depth,
          });
          if (node.depth === 0 && pf.estimatedTokens > budget) {
            warnings.push(
              `Entry file "${node.path}" (~${pf.estimatedTokens} est. tokens) alone exceeds budget (${budget}).`,
            );
          }
          continue;
        }

        includedTokensEst += pf.estimatedTokens;
        const packed: PackedFile = {
          path: pf.path,
          content: pf.content,
          estimatedTokens: pf.estimatedTokens,
          depth: node.depth,
          redactions: pf.redactions,
          importedBy: node.importedBy ? [node.importedBy] : [],
        };
        includedByPath.set(node.path, packed);
        packedFiles.push(packed);
      }

      // Avoid redundant expansion unless new barrel symbols were requested
      const expansionKey = `${node.path}@${node.depth}`;
      if (expandedWith.has(expansionKey) && !hasNewRequestedSymbols) {
        continue;
      }
      expandedWith.add(expansionKey);

      const parsed = getParsed(node.path);
      if (!parsed) continue;

      const reqSet = requestedForFile.get(node.path);
      const requestedNames: string[] | '*' =
        !reqSet || reqSet === '*' ? '*' : Array.from(reqSet);

      const edges = resolveFileEdges(node.path, parsed, fileMap, pathConfig, {
        smartBarrels,
        includeTypes,
        includeDynamic,
        requestedNames,
      });

      // Deterministic ordering
      edges.sort((a, b) => a.targetPath.localeCompare(b.targetPath));

      for (const edge of edges) {
        const nextDepth = node.depth + 1;
        if (nextDepth > depthLimit) {
          if (!includedByPath.has(edge.targetPath) && !skippedSet.has(edge.targetPath)) {
            const targetPf = preparedMap.get(edge.targetPath);
            if (targetPf) {
              skippedSet.add(edge.targetPath);
              skipped.push({
                path: edge.targetPath,
                reason: 'depth_limit',
                estimatedTokens: targetPf.estimatedTokens,
                depth: nextDepth,
              });
            }
          }
          continue;
        }

        queue.push({
          path: edge.targetPath,
          depth: nextDepth,
          importedBy: node.path,
          requestedNames: edge.requestedNames,
        });
      }
    }

    // Record remaining prepared files that were never reached
    for (const pf of preparedMap.values()) {
      if (!includedByPath.has(pf.path) && !skippedSet.has(pf.path)) {
        skipped.push({
          path: pf.path,
          reason: 'unreached',
          estimatedTokens: pf.estimatedTokens,
        });
      }
    }
  }

  const totalRedactions = packedFiles.reduce((acc, f) => acc + f.redactions, 0);
  const reductionPercent =
    totalRepoTokensEst > 0
      ? Math.max(0, ((totalRepoTokensEst - includedTokensEst) / totalRepoTokensEst) * 100)
      : 0;

  const stats: SliceStats = {
    mode,
    totalRepoFiles: preparedMap.size,
    totalRepoTokensEst,
    includedFiles: packedFiles.length,
    includedTokensEst,
    reductionPercent,
    totalRedactions,
    hitBudgetCap,
    budget,
    depth: depthLimit,
  };

  const tree = buildAsciiTree(packedFiles);
  const output = formatSliceOutput(packedFiles, stats, tree, format, options.instruction);

  return {
    files: packedFiles,
    skipped,
    stats,
    tree,
    output,
    warnings,
  };
}
