#!/usr/bin/env node
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Command } from 'commander';
import pc from 'picocolors';
import {
  formatTokenCount,
  parseBudget,
  sliceRepo,
  type OutputFormat,
} from '@reposlice/core';
import { getGitDiffEntries, loadDirectoryFiles } from './fs-loader.js';

interface CliOptions {
  entry?: string[];
  depth: string;
  budget?: string;
  diff?: string | boolean;
  format: string;
  output?: string;
  stdout?: boolean;
  dryRun?: boolean;
  smartBarrels: boolean;
  types: boolean;
  dynamic: boolean;
  redact: boolean;
  ignore?: string[];
  instruction?: string;
}

const program = new Command();

program
  .name('reposlice')
  .description(
    'Surgical Repo-to-Prompt Context Packer for TypeScript & JavaScript repos.',
  )
  .version('0.1.0')
  .argument('[dir]', 'Target repository directory', '.')
  .option(
    '-e, --entry <files...>',
    'Entry file(s) for surgical import-graph slicing (e.g. src/auth/login.ts)',
  )
  .option('-d, --depth <number>', 'Max import graph depth from entry files', '2')
  .option(
    '-b, --budget <tokens>',
    'Hard estimated token cap (e.g. 30k, 128000, 200k)',
  )
  .option(
    '--diff [base]',
    'Use git changed files (working tree + optional base ref like main) as entry points',
  )
  .option('-f, --format <format>', 'Output format: xml, markdown, or json', 'xml')
  .option('-o, --output <file>', 'Write packed output to a specific file path')
  .option('--stdout', 'Print packed prompt directly to stdout')
  .option('--dry-run', 'Show token savings, tree, and skipped files without writing output')
  .option('--no-smart-barrels', 'Follow all exports in barrel index files instead of selective names')
  .option('--no-types', 'Exclude `import type` edges from the dependency graph')
  .option('--no-dynamic', 'Exclude dynamic `import(...)` edges')
  .option('--no-redact', 'Disable automatic secret/API-key redaction')
  .option('-i, --ignore <patterns...>', 'Extra gitignore-style patterns to exclude')
  .option('--instruction <text>', 'Optional instruction block included at top of prompt')
  .action(async (dir: string, opts: CliOptions) => {
    const targetDir = path.resolve(dir);
    const depth = Number.parseInt(opts.depth, 10);
    if (!Number.isFinite(depth) || depth < 0) {
      console.error(pc.red(`Invalid --depth "${opts.depth}". Must be a non-negative integer.`));
      process.exit(1);
    }

    let budget: number | undefined;
    if (opts.budget !== undefined) {
      try {
        budget = parseBudget(opts.budget);
      } catch (err) {
        console.error(pc.red((err as Error).message));
        process.exit(1);
      }
    }

    const format = opts.format.toLowerCase() as OutputFormat;
    if (!['xml', 'markdown', 'json'].includes(format)) {
      console.error(pc.red(`Invalid --format "${opts.format}". Choose xml, markdown, or json.`));
      process.exit(1);
    }

    const entries: string[] = [...(opts.entry ?? [])];
    if (opts.diff !== undefined) {
      const baseRef = typeof opts.diff === 'string' ? opts.diff : undefined;
      try {
        const diffFiles = getGitDiffEntries(targetDir, baseRef);
        if (diffFiles.length === 0) {
          console.error(pc.yellow('No git changes detected for --diff.'));
        }
        entries.push(...diffFiles);
      } catch (err) {
        console.error(
          pc.red(`Failed to inspect git diff in ${targetDir}: ${(err as Error).message}`),
        );
        process.exit(1);
      }
    }

    const files = await loadDirectoryFiles(targetDir);
    if (files.length === 0) {
      console.error(pc.yellow(`No readable text files found in ${targetDir}`));
      process.exit(1);
    }

    const result = sliceRepo(files, {
      entries,
      depth,
      budget,
      smartBarrels: opts.smartBarrels,
      includeTypes: opts.types,
      includeDynamic: opts.dynamic,
      redactSecrets: opts.redact,
      format,
      customIgnore: opts.ignore,
      instruction: opts.instruction,
    });

    if (opts.stdout) {
      process.stdout.write(result.output);
      return;
    }

    // Print concise terminal report
    const { stats } = result;
    console.log('');
    console.log(
      `${pc.bold(pc.cyan('RepoSlice'))} ${pc.dim(`(${stats.mode === 'slice' ? `surgical slice, depth ${stats.depth}` : 'full pack'})`)}`,
    );
    console.log(
      `  Full repo:  ${pc.dim(`~${formatTokenCount(stats.totalRepoTokensEst)} est. tokens`)} (${stats.totalRepoFiles} files)`,
    );
    console.log(
      `  Packed:     ${pc.bold(pc.green(`~${formatTokenCount(stats.includedTokensEst)} est. tokens`))} (${stats.includedFiles} files) ${pc.green(`— ${stats.reductionPercent.toFixed(1)}% saved`)}`,
    );
    if (stats.hitBudgetCap && stats.budget) {
      console.log(
        `  Budget cap: ${pc.yellow(`Reached ~${formatTokenCount(stats.budget)} cap; closest dependencies prioritized.`)}`,
      );
    }
    if (stats.totalRedactions > 0) {
      console.log(
        `  Security:   ${pc.yellow(`${stats.totalRedactions} potential secret(s) redacted.`)}`,
      );
    }
    for (const w of result.warnings) {
      console.log(`  ${pc.yellow('Warning:')} ${w}`);
    }

    console.log('');
    console.log(pc.dim(result.tree));

    const budgetSkipped = result.skipped.filter((s) => s.reason === 'budget_exceeded');
    const depthSkipped = result.skipped.filter((s) => s.reason === 'depth_limit');
    if (depthSkipped.length > 0 || budgetSkipped.length > 0) {
      console.log('');
      if (depthSkipped.length > 0) {
        console.log(
          pc.dim(`  Stopped at depth ${stats.depth}: ${depthSkipped.length} deeper file(s) omitted.`),
        );
      }
      if (budgetSkipped.length > 0) {
        console.log(
          pc.dim(`  Stopped by token budget: ${budgetSkipped.length} file(s) omitted.`),
        );
      }
    }

    console.log(
      pc.dim('\n  Note: Token counts are BPE estimates; Claude and Gemini tokenizers vary slightly.'),
    );

    if (opts.dryRun) {
      console.log('');
      return;
    }

    const ext = format === 'markdown' ? 'md' : format;
    const defaultName = `reposlice-output.${ext}`;
    const outPath = path.resolve(targetDir, opts.output ?? defaultName);
    await writeFile(outPath, result.output, 'utf8');
    console.log(`\n  ${pc.green('Wrote:')} ${outPath}\n`);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(pc.red((err as Error).message));
  process.exit(1);
});
