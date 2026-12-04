import { describe, expect, it } from 'vitest';
import {
  parseBudget,
  prepareRepoIndex,
  redactSecrets,
  slicePreparedRepo,
  sliceRepo,
  type VirtualFile,
} from '../src/index.js';

function makeRepo(): VirtualFile[] {
  return [
    {
      path: '.gitignore',
      content: 'secret-notes/\n*.log\n',
    },
    {
      path: 'tsconfig.json',
      content: `{
        // JSONC comment should parse cleanly
        "compilerOptions": {
          "baseUrl": ".",
          "paths": {
            "@/*": ["src/*"]
          }
        }
      }`,
    },
    {
      path: 'src/auth/login.ts',
      content: `
        // import { fake } from './should-not-follow';
        const doc = "import { alsoFake } from './string-ignored'";
        import { verifyToken } from './jwt.js';
        import { formatCurrency } from '@/utils';
        import type { SessionUser } from '@/types/user';

        export async function login(token: string): Promise<SessionUser | null> {
          const ok = verifyToken(token);
          if (!ok) return null;
          console.log(doc, formatCurrency(100));
          return { id: 'u1', email: 'a@b.com' };
        }
      `,
    },
    {
      path: 'src/auth/jwt.ts',
      content: `
        import { hashString } from '@/utils/hash';
        export function verifyToken(t: string): boolean {
          return hashString(t).length > 0;
        }
      `,
    },
    {
      path: 'src/auth/should-not-follow.ts',
      content: 'export const fake = 1;',
    },
    {
      path: 'src/auth/string-ignored.ts',
      content: 'export const alsoFake = 2;',
    },
    {
      path: 'src/utils/index.ts',
      content: `
        export { formatCurrency } from './currency';
        export { heavyChartBuilder } from './heavy-chart';
      `,
    },
    {
      path: 'src/utils/currency.ts',
      content: `export function formatCurrency(n: number) { return '$' + n.toFixed(2); }`,
    },
    {
      path: 'src/utils/heavy-chart.ts',
      content: `export function heavyChartBuilder() { return '${'x'.repeat(2000)}'; }`,
    },
    {
      path: 'src/utils/hash.ts',
      content: `export function hashString(s: string) { return s.trim(); }`,
    },
    {
      path: 'src/types/user.ts',
      content: `export interface SessionUser { id: string; email: string; }`,
    },
    {
      path: 'src/unrelated/billing.ts',
      content: `export const billing = ${JSON.stringify('y'.repeat(1500))};`,
    },
    {
      path: 'secret-notes/todo.txt',
      content: 'ignored by .gitignore',
    },
    {
      path: 'node_modules/pkg/index.js',
      content: 'ignored by default',
    },
  ];
}

describe('sliceRepo', () => {
  it('resolves tsconfig paths, NodeNext .js->.ts, and smart barrel exports without pulling unrelated modules', () => {
    const res = sliceRepo(makeRepo(), {
      entries: ['src/auth/login.ts'],
      depth: 2,
    });

    const includedPaths = res.files.map((f) => f.path);

    expect(includedPaths).toContain('src/auth/login.ts');
    expect(includedPaths).toContain('src/auth/jwt.ts');
    expect(includedPaths).toContain('src/utils/index.ts');
    expect(includedPaths).toContain('src/utils/currency.ts');
    expect(includedPaths).toContain('src/utils/hash.ts');
    expect(includedPaths).toContain('src/types/user.ts');

    // Should NOT pull unrelated barrel sibling, commented/string imports, or unrelated files
    expect(includedPaths).not.toContain('src/utils/heavy-chart.ts');
    expect(includedPaths).not.toContain('src/auth/should-not-follow.ts');
    expect(includedPaths).not.toContain('src/auth/string-ignored.ts');
    expect(includedPaths).not.toContain('src/unrelated/billing.ts');
    expect(includedPaths).not.toContain('secret-notes/todo.txt');
    expect(includedPaths).not.toContain('node_modules/pkg/index.js');

    expect(res.stats.reductionPercent).toBeGreaterThan(50);
  });

  it('respects depth limit and records depth_limit skipped files', () => {
    const res = sliceRepo(makeRepo(), {
      entries: ['src/auth/login.ts'],
      depth: 1,
    });

    const included = res.files.map((f) => f.path);
    expect(included).toContain('src/auth/login.ts');
    expect(included).toContain('src/auth/jwt.ts');
    expect(included).not.toContain('src/utils/hash.ts');

    const depthSkipped = res.skipped.filter((s) => s.reason === 'depth_limit').map((s) => s.path);
    expect(depthSkipped).toContain('src/utils/hash.ts');
    expect(depthSkipped).toContain('src/utils/currency.ts');
  });

  it('enforces hard token budget cap prioritizing closest dependencies', () => {
    const full = sliceRepo(makeRepo(), {
      entries: ['src/auth/login.ts'],
      depth: 2,
    });

    // Cap below full slice size
    const tightBudget = Math.max(80, Math.floor(full.stats.includedTokensEst * 0.55));
    const capped = sliceRepo(makeRepo(), {
      entries: ['src/auth/login.ts'],
      depth: 2,
      budget: tightBudget,
    });

    expect(capped.stats.includedTokensEst).toBeLessThanOrEqual(tightBudget);
    expect(capped.stats.hitBudgetCap).toBe(true);
    expect(capped.skipped.some((s) => s.reason === 'budget_exceeded')).toBe(true);
    // Entry file (depth 0) must be included before deeper deps
    expect(capped.files[0]?.path).toBe('src/auth/login.ts');
  });

  it('resolves monorepo workspace package imports', () => {
    const monoRepo: VirtualFile[] = [
      {
        path: 'packages/shared/package.json',
        content: JSON.stringify({ name: '@acme/shared', main: './src/index.ts' }),
      },
      {
        path: 'packages/shared/src/index.ts',
        content: 'export const greet = (n: string) => `hi ${n}`;',
      },
      {
        path: 'apps/api/src/server.ts',
        content: `import { greet } from '@acme/shared'; export const msg = greet('world');`,
      },
    ];

    const res = sliceRepo(monoRepo, { entries: ['apps/api/src/server.ts'], depth: 2 });
    expect(res.files.map((f) => f.path)).toEqual([
      'apps/api/src/server.ts',
      'packages/shared/src/index.ts',
    ]);
  });

  it('formats xml, markdown, and json outputs', () => {
    const repo = makeRepo();
    const xml = sliceRepo(repo, { entries: ['src/auth/login.ts'], format: 'xml' });
    const md = sliceRepo(repo, { entries: ['src/auth/login.ts'], format: 'markdown' });
    const json = sliceRepo(repo, { entries: ['src/auth/login.ts'], format: 'json' });

    expect(xml.output).toContain('<reposlice mode="slice"');
    expect(md.output).toContain('# RepoSlice Context (Surgical Slice)');
    expect(() => JSON.parse(json.output)).not.toThrow();
  });

  it('reuses prepared index and AST parse cache across repeated slices', () => {
    const repo = makeRepo();
    const index = prepareRepoIndex(repo);
    expect(index.codeFiles).toContain('src/auth/login.ts');

    const d1 = slicePreparedRepo(index, { entries: ['src/auth/login.ts'], depth: 1 });
    const cacheSizeAfterD1 = index.parsedCache.size;
    expect(cacheSizeAfterD1).toBeGreaterThan(0);

    const d2 = slicePreparedRepo(index, { entries: ['src/auth/login.ts'], depth: 2 });
    expect(d2.stats.includedFiles).toBeGreaterThanOrEqual(d1.stats.includedFiles);
    expect(index.parsedCache.size).toBeGreaterThanOrEqual(cacheSizeAfterD1);

    // Identical output to uncached sliceRepo
    const direct = sliceRepo(repo, { entries: ['src/auth/login.ts'], depth: 2 });
    expect(d2.output).toBe(direct.output);
  });
});

describe('redactSecrets & parseBudget', () => {
  it('redacts real secrets but preserves placeholders', () => {
    const sample = [
      'OPENAI_API_KEY=sk-proj-1234567890abcdefghijklmnop',
      'GITHUB_TOKEN=ghp_1234567890abcdefghijklmnop',
      'DB_URL=postgres://admin:supersecretpass99@db.example.com:5432/app',
      'EXAMPLE_KEY=your_api_key_here',
    ].join('\n');

    const res = redactSecrets(sample);
    expect(res.redactionCount).toBe(3);
    expect(res.content).toContain('[REDACTED:OPENAI_KEY]');
    expect(res.content).toContain('[REDACTED:GITHUB_TOKEN]');
    expect(res.content).toContain('[REDACTED:DB_PASSWORD]');
    expect(res.content).toContain('EXAMPLE_KEY=your_api_key_here');
  });

  it('parses human-friendly token budgets', () => {
    expect(parseBudget('30k')).toBe(30_000);
    expect(parseBudget('1.5M')).toBe(1_500_000);
    expect(parseBudget('128000')).toBe(128_000);
    expect(() => parseBudget('abc')).toThrow();
  });
});
