# RepoSlice

**Surgical Repo-to-Prompt Context Packer for TypeScript & JavaScript.**  
*Stop dumping 350k tokens into your LLM when your bug only touches 15k tokens of code.*

RepoSlice traces your actual **TypeScript / JavaScript AST import graph** (including `tsconfig.json` path aliases, monorepo workspace packages, and smart barrel re-exports) or your **`git diff`**, packs only the files your task depends on, enforces a **hard token budget cap**, and runs **100% locally**—both via `npx reposlice` and in the browser.

> **Language Scope (v0.1):** RepoSlice is intentionally scoped to **TypeScript and JavaScript** (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`) so dependency slicing uses the real TypeScript AST rather than fragile regex.

---

## Why RepoSlice? (vs. Repomix & Gitingest)

| Capability | RepoSlice | Repomix | Gitingest |
| :--- | :--- | :--- | :--- |
| **Core Workflow** | Surgical import-graph & `git diff` slicing | Full-repo packing + compression | Instant URL-swap web digest |
| **Smart Barrel Pruning (`index.ts`)** | Follows only imported symbol names | Full file / Tree-sitter compression | Basic file filters |
| **`tsconfig.json` `paths` + Workspaces** | Built-in | N/A (packs by glob) | N/A |
| **Hard Token Budget Cap (`--budget`)** | BFS stops at closest deps under cap | Token count reporting | Token count reporting |
| **Web UI Privacy** | **100% client-side** (DevTools Network = 0 uploads for local folders) | CLI-first (+ hosted web) | Server-side processing |
| **Visual Token Treemap** | Interactive treemap + click-to-slice | No | No |
| **Multi-Language Support** | TS / JS only (v0.1) | All languages | All languages |

---

## CLI Quick Start

```bash
# Slice starting from one entry file, depth 2, hard 30k estimated token cap
npx reposlice --entry src/auth/login.ts --depth 2 --budget 30k

# Slice from your current git changes (vs main) + their imported dependencies
npx reposlice --diff main --budget 40k

# Preview tree & before/after token savings without writing a file
npx reposlice -e src/auth/login.ts -b 30k --dry-run

# Output Markdown directly to stdout (great for piping to clipboard)
npx reposlice -e src/auth/login.ts -f markdown --stdout
```

### Key CLI Flags

- `-e, --entry <files...>`: Entry file(s) for BFS dependency slicing.
- `-d, --depth <number>`: Maximum import depth from entry files (default: `2`).
- `-b, --budget <tokens>`: Hard estimated token cap (e.g. `30k`, `128000`). BFS prioritizes closest dependencies first and stops before exceeding the cap.
- `--diff [base]`: Uses modified/staged/untracked git files (and optional diff against `base`, e.g., `main`) as entry points.
- `-f, --format <xml|markdown|json>`: Output format (default: `xml`).
- `--no-smart-barrels`: Disable selective named re-export pruning in barrel files.
- `--no-types`: Exclude `import type` edges.
- `--no-redact`: Disable automatic API key / secret redaction.

---

## Client-Side Web Studio

Run locally:

```bash
npm install
npm run dev:web
```

- **Local Folder / `.zip` Drop:** Uses the File System Access API on Chromium with `<input webkitdirectory>` and `.zip` (`fflate`) fallbacks for Firefox & Safari. Local code never leaves your browser.
- **Public GitHub Repo Loader:** Fetches trees & raw blobs directly from GitHub in-browser (supports an optional local-only PAT kept strictly in browser memory).
- **Visual Token Treemap:** Spot which folders/files consume your context window, pick a model budget preset (`32k`, `128k`, `200k`, `1M`), and click any TS/JS block to toggle it as an entry point.

---

## Token Estimation Note

Token counts are **BPE estimates** (`gpt-tokenizer`). Exact counts vary slightly for Anthropic Claude and Google Gemini tokenizers, so all counts are labeled as estimates.

---

## Architecture

```text
reposlice/
├── packages/
│   ├── core/        # Ignore filter, secret redactor, BPE estimator, TS AST import-graph & barrel slicer
│   └── cli/         # `reposlice` CLI (--entry, --depth, --budget, --diff)
└── apps/
    └── web/         # 100% client-side React + Vite + Tailwind treemap studio
```

---

## Support

If RepoSlice saved you tokens or debugging time, consider starring the repo or buying a coffee via `.github/FUNDING.yml`!

## License

MIT
