import { unzipSync, strFromU8 } from 'fflate';
import { createIgnoreFilter } from '@reposlice/core/ignore';
import { normalizePosixPath, type VirtualFile } from '@reposlice/core/meta';

const MAX_FILE_BYTES = 1_200_000;
const SKIP_DIR_SEGMENTS = new Set([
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

function shouldSkipPathEarly(posixPath: string): boolean {
  const parts = posixPath.split('/');
  return parts.some((seg) => SKIP_DIR_SEGMENTS.has(seg));
}

export async function loadFromFileList(fileList: FileList): Promise<VirtualFile[]> {
  const files: VirtualFile[] = [];
  for (const file of Array.from(fileList)) {
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    // Strip top-level selected folder name so paths match repo root
    const normalized = normalizePosixPath(rawRel);
    const firstSlash = normalized.indexOf('/');
    const relPath = firstSlash !== -1 ? normalized.slice(firstSlash + 1) : normalized;
    if (!relPath || shouldSkipPathEarly(relPath)) continue;
    if (file.size > MAX_FILE_BYTES) continue;

    const content = await file.text();
    files.push({ path: relPath, content, sizeBytes: file.size });
  }
  return files;
}

export async function loadFromDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
): Promise<VirtualFile[]> {
  const files: VirtualFile[] = [];

  async function walk(handle: FileSystemDirectoryHandle, prefix: string): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    for await (const [name, entry] of (handle as any).entries() as AsyncIterable<[string, FileSystemHandle]>) {
      const rel = prefix ? `${prefix}/${name}` : name;
      if (entry.kind === 'directory') {
        if (SKIP_DIR_SEGMENTS.has(name)) continue;
        await walk(entry as FileSystemDirectoryHandle, rel);
      } else if (entry.kind === 'file') {
        if (shouldSkipPathEarly(rel)) continue;
        const file = await (entry as FileSystemFileHandle).getFile();
        if (file.size > MAX_FILE_BYTES) continue;
        const content = await file.text();
        files.push({ path: normalizePosixPath(rel), content, sizeBytes: file.size });
      }
    }
  }

  await walk(dirHandle, '');
  return files;
}

function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntry,
): Promise<FileSystemEntry[]> {
  const reader = dirEntry.createReader();
  const all: FileSystemEntry[] = [];

  return new Promise((resolve, reject) => {
    const readBatch = () => {
      // Chromium returns at most 100 entries per readEntries() call, so loop until empty.
      reader.readEntries(
        (batch) => {
          if (batch.length === 0) {
            resolve(all);
          } else {
            all.push(...batch);
            readBatch();
          }
        },
        (err) => reject(err),
      );
    };
    readBatch();
  });
}

function readEntryFile(fileEntry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => {
    fileEntry.file(resolve, reject);
  });
}

/**
 * Recursively loads files or dropped folders from a DataTransfer payload.
 * DataTransfer.files does not recurse subdirectories when a folder is dropped,
 * so we traverse DataTransferItem.webkitGetAsEntry() and fall back to FileList.
 */
export async function loadFromDataTransfer(
  dataTransfer: DataTransfer,
): Promise<{ files: VirtualFile[]; label: string }> {
  const droppedZip = dataTransfer.files?.[0];
  if (
    dataTransfer.files?.length === 1 &&
    droppedZip &&
    droppedZip.name.toLowerCase().endsWith('.zip')
  ) {
    return {
      files: await loadFromZipFile(droppedZip),
      label: droppedZip.name,
    };
  }

  const items = Array.from(dataTransfer.items ?? []);
  const entries = items
    .map((item) =>
      typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null,
    )
    .filter((entry): entry is FileSystemEntry => entry !== null);

  if (entries.length === 0) {
    if (dataTransfer.files?.length > 0) {
      return {
        files: await loadFromFileList(dataTransfer.files),
        label: 'dropped-files',
      };
    }
    return { files: [], label: 'dropped-files' };
  }

  const singleDir = entries.length === 1 && entries[0].isDirectory ? entries[0] : null;
  const label = singleDir ? singleDir.name : entries.length === 1 ? entries[0].name : 'dropped-folder';
  const files: VirtualFile[] = [];

  async function walkEntry(entry: FileSystemEntry, prefix: string): Promise<void> {
    if (entry.isDirectory) {
      if (SKIP_DIR_SEGMENTS.has(entry.name)) return;
      const children = await readAllDirectoryEntries(entry as FileSystemDirectoryEntry);
      for (const child of children) {
        const nextPrefix = prefix ? `${prefix}/${child.name}` : child.name;
        await walkEntry(child, nextPrefix);
      }
      return;
    }

    if (entry.isFile) {
      const rel = normalizePosixPath(prefix || entry.name);
      if (!rel || shouldSkipPathEarly(rel)) return;
      const file = await readEntryFile(entry as FileSystemFileEntry);
      if (file.size > MAX_FILE_BYTES) return;
      const content = await file.text();
      files.push({ path: rel, content, sizeBytes: file.size });
    }
  }

  if (singleDir) {
    // Strip the single dropped root folder name so paths stay relative to repo root
    const children = await readAllDirectoryEntries(singleDir as FileSystemDirectoryEntry);
    for (const child of children) {
      await walkEntry(child, child.name);
    }
  } else {
    for (const entry of entries) {
      await walkEntry(entry, entry.name);
    }
  }

  return { files, label };
}

export async function loadFromZipFile(zipFile: File): Promise<VirtualFile[]> {
  const buffer = new Uint8Array(await zipFile.arrayBuffer());
  const unzipped = unzipSync(buffer);
  const rawPaths = Object.keys(unzipped).filter((p) => !p.endsWith('/'));

  // Detect common top-level wrapper folder (common in GitHub zip downloads)
  const firstSegments = new Set(
    rawPaths.map((p) => p.split('/')[0]).filter(Boolean),
  );
  const stripRootPrefix =
    firstSegments.size === 1 && rawPaths.every((p) => p.includes('/'))
      ? `${Array.from(firstSegments)[0]}/`
      : '';

  const files: VirtualFile[] = [];
  for (const rawPath of rawPaths) {
    const clean = stripRootPrefix && rawPath.startsWith(stripRootPrefix)
      ? rawPath.slice(stripRootPrefix.length)
      : rawPath;
    const norm = normalizePosixPath(clean);
    if (!norm || shouldSkipPathEarly(norm)) continue;
    const bytes = unzipped[rawPath];
    if (!bytes || bytes.byteLength > MAX_FILE_BYTES) continue;
    const content = strFromU8(bytes);
    files.push({ path: norm, content, sizeBytes: bytes.byteLength });
  }
  return files;
}

export function parseGitHubRepoInput(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\.git$/, '').replace(/\/+$/, '');
  if (!trimmed) return null;

  const urlMatch = /^https?:\/\/github\.com\/([^/]+)\/([^/]+)/i.exec(trimmed);
  if (urlMatch) {
    return { owner: urlMatch[1], repo: urlMatch[2] };
  }

  const slugMatch = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(trimmed);
  if (slugMatch) {
    return { owner: slugMatch[1], repo: slugMatch[2] };
  }
  return null;
}

export async function loadFromGitHubRepo(
  repoInput: string,
  token?: string,
  onProgress?: (msg: string) => void,
): Promise<VirtualFile[]> {
  const parsed = parseGitHubRepoInput(repoInput);
  if (!parsed) {
    throw new Error('Enter a valid GitHub URL or owner/repo slug (e.g. vercel/next.js).');
  }

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
  };
  if (token?.trim()) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }

  onProgress?.(`Fetching repository metadata for ${parsed.owner}/${parsed.repo}...`);
  const metaRes = await fetch(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}`,
    { headers },
  );
  if (!metaRes.ok) {
    if (metaRes.status === 403) {
      throw new Error(
        'GitHub API rate limit reached (60/hr unauthenticated). Add a local-only PAT or drop a .zip of the repo.',
      );
    }
    throw new Error(`GitHub lookup failed (${metaRes.status}). Check owner/repo or token.`);
  }
  const meta = (await metaRes.json()) as { default_branch: string };
  const branch = meta.default_branch || 'main';

  onProgress?.(`Reading file tree (${branch})...`);
  const treeRes = await fetch(
    `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`,
    { headers },
  );
  if (!treeRes.ok) {
    throw new Error(`Failed to fetch git tree (${treeRes.status}).`);
  }

  const treeData = (await treeRes.json()) as {
    truncated?: boolean;
    tree: Array<{ path: string; type: string; size?: number }>;
  };

  const blobs = treeData.tree.filter(
    (item) =>
      item.type === 'blob' &&
      (item.size ?? 0) <= MAX_FILE_BYTES &&
      !shouldSkipPathEarly(item.path),
  );

  const ignoreFilter = createIgnoreFilter([]);
  const candidateBlobs = blobs.filter((b) => !ignoreFilter.isIgnored(b.path));

  // Cap single browser fetch to 180 files so unauthenticated users don't stall
  const limitedBlobs = candidateBlobs.slice(0, 180);
  const files: VirtualFile[] = [];

  const CONCURRENCY = 12;
  for (let i = 0; i < limitedBlobs.length; i += CONCURRENCY) {
    const batch = limitedBlobs.slice(i, i + CONCURRENCY);
    onProgress?.(
      `Downloading files (${Math.min(i + batch.length, limitedBlobs.length)}/${limitedBlobs.length})...`,
    );
    const loaded = await Promise.all(
      batch.map(async (item) => {
        const rawUrl = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${encodeURIComponent(branch)}/${item.path}`;
        const res = await fetch(rawUrl);
        if (!res.ok) return null;
        const content = await res.text();
        return {
          path: normalizePosixPath(item.path),
          content,
          sizeBytes: item.size,
        } satisfies VirtualFile;
      }),
    );
    for (const f of loaded) {
      if (f) files.push(f);
    }
  }

  return files;
}

export function createSampleRepo(): VirtualFile[] {
  return [
    {
      path: '.gitignore',
      content: 'dist/\nnode_modules/\n.env\n',
    },
    {
      path: 'package.json',
      content: JSON.stringify(
        { name: 'acme-saas', version: '1.0.0', type: 'module' },
        null,
        2,
      ),
    },
    {
      path: 'tsconfig.json',
      content: JSON.stringify(
        {
          compilerOptions: {
            baseUrl: '.',
            paths: { '@/*': ['src/*'] },
          },
        },
        null,
        2,
      ),
    },
    {
      path: 'src/auth/login.ts',
      content: `import { verifyJwt } from './jwt';
import { formatAuditLog } from '@/utils';
import type { AuthSession } from '@/types/auth';

export async function loginWithToken(token: string): Promise<AuthSession | null> {
  const payload = verifyJwt(token);
  if (!payload) return null;
  console.info(formatAuditLog('login', payload.userId));
  return { userId: payload.userId, role: payload.role, issuedAt: Date.now() };
}
`,
    },
    {
      path: 'src/auth/jwt.ts',
      content: `import { constantTimeEqual } from '@/utils/crypto';

export interface JwtPayload {
  userId: string;
  role: 'admin' | 'member';
}

export function verifyJwt(token: string): JwtPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  if (!constantTimeEqual(parts[2], 'valid-sig')) return null;
  return { userId: 'usr_42', role: 'admin' };
}
`,
    },
    {
      path: 'src/types/auth.ts',
      content: `export interface AuthSession {
  userId: string;
  role: 'admin' | 'member';
  issuedAt: number;
}
`,
    },
    {
      path: 'src/utils/index.ts',
      content: `export { formatAuditLog } from './audit';
export { renderAnalyticsDashboard } from './heavy-analytics';
export { exportCsvReport } from './csv-export';
`,
    },
    {
      path: 'src/utils/audit.ts',
      content: `export function formatAuditLog(action: string, actorId: string): string {
  return \`[audit] \${new Date().toISOString()} actor=\${actorId} action=\${action}\`;
}
`,
    },
    {
      path: 'src/utils/crypto.ts',
      content: `export function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
`,
    },
    {
      path: 'src/utils/heavy-analytics.ts',
      content: `// Intentionally bulky module skipped by smart barrel resolution!
export function renderAnalyticsDashboard() {
  return ${JSON.stringify('analytics-chart-data-'.repeat(180))};
}
`,
    },
    {
      path: 'src/utils/csv-export.ts',
      content: `export function exportCsvReport(rows: string[][]) {
  return rows.map((r) => r.join(',')).join('\\n') + '\\n' + ${JSON.stringify('padding-'.repeat(120))};
}
`,
    },
    {
      path: 'src/billing/stripe-sync.ts',
      content: `// Unrelated billing module with sample secret to show redaction
const STRIPE_KEY = "sk-proj-1234567890abcdefghijklmnopqrstuvwxyz";
export function syncInvoices() {
  return STRIPE_KEY.slice(0, 4) + ${JSON.stringify('invoice-batch-'.repeat(160))};
}
`,
    },
    {
      path: 'src/locales/en.json',
      content: JSON.stringify(
        Object.fromEntries(
          Array.from({ length: 60 }, (_, i) => [`key_${i}`, `Localized marketing string number ${i} for landing page hero section.`]),
        ),
        null,
        2,
      ),
    },
  ];
}
