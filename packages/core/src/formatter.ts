import { formatTokenCount } from './tokenizer.js';
import type { OutputFormat, PackedFile, SliceStats } from './types.js';

interface TreeNode {
  name: string;
  children: Map<string, TreeNode>;
  file?: PackedFile;
}

export function buildAsciiTree(files: PackedFile[]): string {
  if (files.length === 0) return '(empty)';

  const root: TreeNode = { name: '.', children: new Map() };
  for (const f of files) {
    const parts = f.path.split('/');
    let curr = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      let next = curr.children.get(part);
      if (!next) {
        next = { name: part, children: new Map() };
        curr.children.set(part, next);
      }
      if (i === parts.length - 1) {
        next.file = f;
      }
      curr = next;
    }
  }

  const lines: string[] = ['.'];
  const render = (node: TreeNode, prefix: string) => {
    const entries = Array.from(node.children.values()).sort((a, b) => {
      const aIsDir = a.children.size > 0 && !a.file;
      const bIsDir = b.children.size > 0 && !b.file;
      if (aIsDir !== bIsDir) return aIsDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    entries.forEach((child, idx) => {
      const isLast = idx === entries.length - 1;
      const connector = isLast ? '└── ' : '├── ';
      const tokenTag = child.file
        ? ` (~${formatTokenCount(child.file.estimatedTokens)} tok, d${child.file.depth})`
        : '';
      lines.push(`${prefix}${connector}${child.name}${tokenTag}`);
      if (child.children.size > 0) {
        render(child, `${prefix}${isLast ? '    ' : '│   '}`);
      }
    });
  };

  render(root, '');
  return lines.join('\n');
}

function getFenceLang(path: string): string {
  const dot = path.lastIndexOf('.');
  if (dot === -1) return '';
  const ext = path.slice(dot + 1).toLowerCase();
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    mts: 'typescript',
    cts: 'typescript',
    js: 'javascript',
    jsx: 'jsx',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    md: 'markdown',
    yml: 'yaml',
    yaml: 'yaml',
    css: 'css',
    html: 'html',
  };
  return map[ext] ?? ext;
}

function escapeXmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function escapeCdataEnd(content: string): string {
  return content.replace(/\]\]>/g, ']]]]><![CDATA[>');
}

export function formatSliceOutput(
  files: PackedFile[],
  stats: SliceStats,
  tree: string,
  format: OutputFormat,
  instruction?: string,
): string {
  if (format === 'json') {
    return JSON.stringify(
      {
        generator: 'reposlice',
        stats,
        instruction: instruction ?? null,
        tree,
        files: files.map((f) => ({
          path: f.path,
          depth: f.depth,
          estimatedTokens: f.estimatedTokens,
          importedBy: f.importedBy,
          content: f.content,
        })),
      },
      null,
      2,
    );
  }

  if (format === 'markdown') {
    const parts: string[] = [
      `# RepoSlice Context (${stats.mode === 'slice' ? 'Surgical Slice' : 'Full Pack'})`,
      '',
      `- **Included:** ${stats.includedFiles} / ${stats.totalRepoFiles} files`,
      `- **Estimated Tokens:** ~${formatTokenCount(stats.includedTokensEst)} (down from ~${formatTokenCount(stats.totalRepoTokensEst)} full repo, **${stats.reductionPercent.toFixed(1)}% saved**)`,
      '',
    ];
    if (instruction) {
      parts.push('## Instruction', '', instruction, '');
    }
    parts.push('## Directory Structure', '', '```text', tree, '```', '', '## Files', '');
    for (const f of files) {
      const lang = getFenceLang(f.path);
      parts.push(`### \`${f.path}\` (~${formatTokenCount(f.estimatedTokens)} est. tokens)`, '');
      parts.push(`\`\`\`${lang}`, f.content, '```', '');
    }
    return parts.join('\n');
  }

  // Default: XML (optimal structure for Claude / GPT / Gemini)
  const lines: string[] = [
    `<reposlice mode="${stats.mode}" included_files="${stats.includedFiles}" total_repo_files="${stats.totalRepoFiles}" estimated_tokens="${stats.includedTokensEst}" full_repo_estimated_tokens="${stats.totalRepoTokensEst}" reduction_percent="${stats.reductionPercent.toFixed(1)}">`,
  ];
  if (instruction) {
    lines.push(`  <instruction>${escapeCdataEnd(instruction)}</instruction>`);
  }
  lines.push('  <directory_tree><![CDATA[');
  lines.push(tree);
  lines.push('  ]]></directory_tree>');
  lines.push('  <files>');
  for (const f of files) {
    lines.push(
      `    <file path="${escapeXmlAttr(f.path)}" depth="${f.depth}" estimated_tokens="${f.estimatedTokens}"><![CDATA[`,
    );
    lines.push(escapeCdataEnd(f.content));
    lines.push('    ]]></file>');
  }
  lines.push('  </files>');
  lines.push('</reposlice>');
  return lines.join('\n');
}
