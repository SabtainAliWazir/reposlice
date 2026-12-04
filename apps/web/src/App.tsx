import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  FolderOpen,
  Github,
  Layers,
  Scissors,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  formatTokenCount,
  isCodeFile,
  MODEL_PRESETS,
  type OutputFormat,
  type SliceResult,
  type VirtualFile,
} from '@reposlice/core/meta';
import { TokenTreemap, type TreemapItem } from './components/TokenTreemap';
import {
  createSampleRepo,
  loadFromDirectoryHandle,
  loadFromFileList,
  loadFromGitHubRepo,
  loadFromZipFile,
} from './repo-loaders';
import { useSlicerWorker } from './workers/useSlicerWorker';

export function App() {
  const [repoName, setRepoName] = useState<string>('acme-saas (sample)');
  const [repoVersion, setRepoVersion] = useState<number>(1);
  const [files, setFiles] = useState<VirtualFile[]>(() => createSampleRepo());
  const [entries, setEntries] = useState<string[]>(['src/auth/login.ts']);
  const [depth, setDepth] = useState<number>(2);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('compact-32k');
  const [budget, setBudget] = useState<number>(28_000);
  const [useBudgetCap, setUseBudgetCap] = useState<boolean>(true);
  const [smartBarrels, setSmartBarrels] = useState<boolean>(true);
  const [redactSecrets, setRedactSecrets] = useState<boolean>(true);
  const [format, setFormat] = useState<OutputFormat>('xml');

  const [githubInput, setGithubInput] = useState<string>('');
  const [githubToken, setGithubToken] = useState<string>('');
  const [showPat, setShowPat] = useState<boolean>(false);
  const [loadingMsg, setLoadingMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [isDragging, setIsDragging] = useState<boolean>(false);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);

  const repoKey = `${repoName}#${repoVersion}`;
  const sliceOptions = useMemo(
    () => ({
      entries,
      depth,
      budget: useBudgetCap ? budget : undefined,
      smartBarrels,
      redactSecrets,
      format,
    }),
    [entries, depth, useBudgetCap, budget, smartBarrels, redactSecrets, format],
  );

  const {
    result: workerResult,
    codeFiles: workerCodeFiles,
    isSlicing,
    durationMs,
    cacheHit,
    workerError,
  } = useSlicerWorker(repoKey, files, sliceOptions);

  const emptyFallback: SliceResult = useMemo(
    () => ({
      files: [],
      skipped: [],
      stats: {
        mode: entries.length > 0 ? 'slice' : 'full',
        totalRepoFiles: files.length,
        totalRepoTokensEst: 0,
        includedFiles: 0,
        includedTokensEst: 0,
        reductionPercent: 0,
        totalRedactions: 0,
        hitBudgetCap: false,
        budget: useBudgetCap ? budget : undefined,
        depth,
      },
      tree: '',
      output: '',
      warnings: [],
    }),
    [entries.length, files.length, useBudgetCap, budget, depth],
  );

  const result = workerResult ?? emptyFallback;

  const codeFiles = useMemo(() => {
    if (workerCodeFiles.length > 0) return workerCodeFiles;
    return files
      .map((f) => f.path)
      .filter((p) => isCodeFile(p))
      .sort((a, b) => a.localeCompare(b));
  }, [workerCodeFiles, files]);

  const treemapItems = useMemo<TreemapItem[]>(() => {
    const items: TreemapItem[] = [];
    const entrySet = new Set(entries);
    for (const pf of result.files) {
      items.push({
        path: pf.path,
        tokens: pf.estimatedTokens,
        depth: pf.depth,
        status: entrySet.has(pf.path) ? 'entry' : 'included',
      });
    }
    for (const sk of result.skipped) {
      if (sk.estimatedTokens <= 0) continue;
      if (sk.reason === 'budget_exceeded' || sk.reason === 'depth_limit' || sk.reason === 'unreached') {
        items.push({
          path: sk.path,
          tokens: sk.estimatedTokens,
          depth: sk.depth,
          status: sk.reason,
        });
      }
    }
    return items;
  }, [result, entries]);

  const applyLoadedRepo = useCallback((loaded: VirtualFile[], label: string) => {
    setErrorMsg('');
    setFiles(loaded);
    setRepoName(label);
    setRepoVersion((v) => v + 1);
    const firstCode = loaded.find((f) => isCodeFile(f.path) && !f.path.endsWith('.d.ts'));
    setEntries(firstCode ? [firstCode.path] : []);
  }, []);

  const handlePickFolder = async () => {
    setErrorMsg('');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const picker = (window as any).showDirectoryPicker as
      | (() => Promise<FileSystemDirectoryHandle>)
      | undefined;

    if (picker) {
      try {
        const handle = await picker();
        setLoadingMsg(`Reading ${handle.name}...`);
        const loaded = await loadFromDirectoryHandle(handle);
        applyLoadedRepo(loaded, handle.name);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setErrorMsg((err as Error).message);
        }
      } finally {
        setLoadingMsg('');
      }
      return;
    }

    // Firefox / Safari fallback
    folderInputRef.current?.click();
  };

  const handleFolderInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files;
    if (!list || list.length === 0) return;
    setLoadingMsg('Reading selected folder...');
    try {
      const loaded = await loadFromFileList(list);
      const rootLabel = list[0]?.webkitRelativePath.split('/')[0] || 'local-folder';
      applyLoadedRepo(loaded, rootLabel);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoadingMsg('');
      e.target.value = '';
    }
  };

  const handleZipChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLoadingMsg(`Unzipping ${file.name}...`);
    try {
      const loaded = await loadFromZipFile(file);
      applyLoadedRepo(loaded, file.name);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoadingMsg('');
      e.target.value = '';
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    setErrorMsg('');

    const droppedFile = e.dataTransfer.files?.[0];
    if (droppedFile && droppedFile.name.toLowerCase().endsWith('.zip')) {
      setLoadingMsg(`Unzipping ${droppedFile.name}...`);
      try {
        const loaded = await loadFromZipFile(droppedFile);
        applyLoadedRepo(loaded, droppedFile.name);
      } catch (err) {
        setErrorMsg((err as Error).message);
      } finally {
        setLoadingMsg('');
      }
      return;
    }

    if (e.dataTransfer.files?.length > 0) {
      setLoadingMsg('Reading dropped files...');
      try {
        const loaded = await loadFromFileList(e.dataTransfer.files);
        applyLoadedRepo(loaded, 'dropped-files');
      } catch (err) {
        setErrorMsg((err as Error).message);
      } finally {
        setLoadingMsg('');
      }
    }
  };

  const handleLoadGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!githubInput.trim()) return;
    setErrorMsg('');
    try {
      const loaded = await loadFromGitHubRepo(githubInput, githubToken, setLoadingMsg);
      applyLoadedRepo(loaded, githubInput.trim());
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setLoadingMsg('');
    }
  };

  const toggleEntry = (path: string) => {
    setEntries((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path],
    );
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(result.output);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownload = () => {
    const ext = format === 'markdown' ? 'md' : format;
    const blob = new Blob([result.output], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `reposlice-context.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const activePreset = MODEL_PRESETS.find((m) => m.id === selectedPresetId) ?? MODEL_PRESETS[0];
  const budgetRatio = budget > 0 ? Math.min(100, (result.stats.includedTokensEst / budget) * 100) : 0;
  const budgetBarColor =
    budgetRatio >= 95 ? 'bg-amber-400' : budgetRatio >= 75 ? 'bg-cyan-400' : 'bg-emerald-400';

  return (
    <div
      className="min-h-screen bg-zinc-950 text-zinc-100"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      {/* Hidden fallbacks for cross-browser folder / zip loading */}
      <input
        ref={folderInputRef}
        type="file"
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        {...({ webkitdirectory: '', directory: '' } as any)}
        multiple
        className="hidden"
        onChange={handleFolderInputChange}
      />
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip"
        className="hidden"
        onChange={handleZipChange}
      />

      {isDragging && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/85 backdrop-blur-sm">
          <div className="rounded-2xl border-2 border-dashed border-emerald-400 bg-zinc-900 px-10 py-8 text-center">
            <Upload className="mx-auto mb-3 h-10 w-10 text-emerald-400" />
            <p className="text-lg font-semibold">Drop your .zip or project folder</p>
            <p className="mt-1 text-sm text-zinc-400">Processed 100% locally in your browser</p>
          </div>
        </div>
      )}

      <header className="border-b border-zinc-800/80 bg-zinc-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 ring-1 ring-emerald-500/40">
              <Scissors className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight">RepoSlice</h1>
                <span className="rounded-full bg-emerald-500/10 px-2 py-0.5 font-mono text-[11px] text-emerald-300 ring-1 ring-emerald-500/30">
                  TS / JS Surgical Packer
                </span>
              </div>
              <p className="text-xs text-zinc-400">
                Slice repositories by import graph &amp; token budget — instead of dumping 350k tokens.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1.5 text-zinc-300">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              100% Client-Side • Local folders never leave browser
            </span>
            <code className="rounded-lg border border-zinc-800 bg-zinc-900 px-2.5 py-1.5 font-mono text-zinc-300">
              npx reposlice -e src/auth.ts -b 30k
            </code>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-5 py-6">
        {/* Source Picker */}
        <section className="grid gap-4 rounded-2xl border border-zinc-800/90 bg-zinc-900/40 p-4 lg:grid-cols-12">
          <div className="flex flex-wrap items-center gap-2.5 lg:col-span-6">
            <button
              type="button"
              onClick={handlePickFolder}
              className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 cursor-pointer"
            >
              <FolderOpen className="h-4 w-4" />
              Open Local Folder
            </button>
            <button
              type="button"
              onClick={() => zipInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-lg border border-zinc-700 bg-zinc-900 px-3.5 py-2 text-sm font-medium text-zinc-200 transition hover:border-zinc-500 cursor-pointer"
            >
              <Upload className="h-4 w-4" />
              Drop / Pick .zip
            </button>
            <button
              type="button"
              onClick={() => applyLoadedRepo(createSampleRepo(), 'acme-saas (sample)')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 transition hover:border-zinc-700 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5 text-cyan-400" />
              Reset Sample
            </button>
            <span className="ml-auto font-mono text-xs text-zinc-400">
              Loaded: <strong className="text-zinc-200">{repoName}</strong>
            </span>
          </div>

          <form onSubmit={handleLoadGitHub} className="flex flex-wrap items-center gap-2 lg:col-span-6">
            <div className="relative flex-1 min-w-[200px]">
              <Github className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
              <input
                type="text"
                value={githubInput}
                onChange={(e) => setGithubInput(e.target.value)}
                placeholder="owner/repo or https://github.com/..."
                className="w-full rounded-lg border border-zinc-700 bg-zinc-950 py-2 pl-9 pr-3 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={() => setShowPat((v) => !v)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-2 text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              {showPat ? 'Hide PAT' : '+ Local PAT'}
            </button>
            <button
              type="submit"
              className="rounded-lg border border-zinc-700 bg-zinc-800 px-3.5 py-2 text-sm font-medium text-zinc-100 hover:bg-zinc-700 cursor-pointer"
            >
              Fetch Repo
            </button>
            {showPat && (
              <input
                type="password"
                value={githubToken}
                onChange={(e) => setGithubToken(e.target.value)}
                placeholder="Optional GitHub PAT (stays in browser memory only)"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder:text-zinc-600 focus:border-emerald-500 focus:outline-none"
              />
            )}
          </form>

          {(loadingMsg || errorMsg || workerError) && (
            <div className="lg:col-span-12">
              {loadingMsg && (
                <p className="font-mono text-xs text-cyan-400">{loadingMsg}</p>
              )}
              {(errorMsg || workerError) && (
                <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  {errorMsg || workerError}
                </p>
              )}
            </div>
          )}
        </section>

        {/* Hero Before/After Stats + Model Budget Bar */}
        <section className="grid gap-4 lg:grid-cols-12">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4 lg:col-span-5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                Context Reduction
              </span>
              <div className="flex items-center gap-2">
                {isSlicing ? (
                  <span className="font-mono text-[11px] text-cyan-400">
                    Slicing in worker...
                  </span>
                ) : (
                  durationMs !== null && (
                    <span className="font-mono text-[11px] text-zinc-500">
                      {durationMs}ms {cacheHit ? '• cached AST' : '• indexed'}
                    </span>
                  )
                )}
                <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-xs font-semibold text-emerald-300">
                  {result.stats.reductionPercent.toFixed(1)}% saved
                </span>
              </div>
            </div>

            <div className="mt-3 flex items-baseline gap-3 font-mono">
              <span className="text-lg text-zinc-500 line-through">
                ~{formatTokenCount(result.stats.totalRepoTokensEst)}
              </span>
              <span className="text-zinc-600">-&gt;</span>
              <span className="text-3xl font-bold text-emerald-400">
                ~{formatTokenCount(result.stats.includedTokensEst)}
              </span>
              <span className="text-xs text-zinc-400">est. tokens</span>
            </div>

            <div className="mt-2 flex flex-wrap gap-3 text-xs text-zinc-400">
              <span>
                Files:{' '}
                <strong className="text-zinc-200">
                  {result.stats.includedFiles} / {result.stats.totalRepoFiles}
                </strong>
              </span>
              <span>
                Mode:{' '}
                <strong className="text-zinc-200">
                  {result.stats.mode === 'slice' ? `Surgical (depth ${depth})` : 'Full Repo'}
                </strong>
              </span>
              {result.stats.totalRedactions > 0 && (
                <span className="text-amber-300">
                  {result.stats.totalRedactions} secret(s) redacted
                </span>
              )}
            </div>
            <p className="mt-2 text-[11px] text-zinc-500">
              * BPE estimates (GPT tokenizer). Claude &amp; Gemini tokenizers differ slightly.
            </p>
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4 lg:col-span-7">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">
                Hard Token Budget Cap
              </span>
              <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useBudgetCap}
                  onChange={(e) => setUseBudgetCap(e.target.checked)}
                  className="accent-emerald-500"
                />
                Enforce hard cap ({formatTokenCount(budget)} tokens)
              </label>
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              {MODEL_PRESETS.map((preset) => {
                const active = preset.id === selectedPresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      setSelectedPresetId(preset.id);
                      setBudget(preset.recommendedBudget);
                      setUseBudgetCap(true);
                    }}
                    className={`rounded-lg border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                      active
                        ? 'border-emerald-500/70 bg-emerald-500/15 text-emerald-200'
                        : 'border-zinc-800 bg-zinc-950 text-zinc-400 hover:border-zinc-700'
                    }`}
                  >
                    <div className="font-medium">{preset.name}</div>
                  </button>
                );
              })}
            </div>

            <div className="mt-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-zinc-400">{activePreset.note}</span>
                <span className="font-mono text-zinc-300">
                  {budgetRatio.toFixed(0)}% of {formatTokenCount(budget)} cap
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-800">
                <div
                  className={`h-full transition-all duration-300 ${budgetBarColor}`}
                  style={{ width: `${budgetRatio}%` }}
                />
              </div>
              <input
                type="range"
                min={2000}
                max={250000}
                step={2000}
                value={Math.min(budget, 250000)}
                onChange={(e) => setBudget(Number(e.target.value))}
                className="w-full accent-emerald-500"
              />
            </div>
          </div>
        </section>

        {/* Main Workspace: Entry Picker + Treemap + Output */}
        <section className="grid gap-6 lg:grid-cols-12">
          {/* Left sidebar: Entry points & Slicing knobs */}
          <div className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4 lg:col-span-4">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 text-sm font-semibold">
                <Layers className="h-4 w-4 text-emerald-400" />
                Entry Files (--entry)
              </h2>
              {entries.length > 0 && (
                <button
                  type="button"
                  onClick={() => setEntries([])}
                  className="text-xs text-zinc-400 hover:text-zinc-200 cursor-pointer"
                >
                  Clear (Full mode)
                </button>
              )}
            </div>

            <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-zinc-400">Import Depth (--depth)</span>
                <span className="font-mono font-semibold text-emerald-400">{depth}</span>
              </div>
              <input
                type="range"
                min={0}
                max={5}
                value={depth}
                onChange={(e) => setDepth(Number(e.target.value))}
                className="w-full accent-emerald-500"
              />
              <label className="flex items-center justify-between pt-1 text-zinc-300 cursor-pointer">
                <span>Smart barrel pruning (index.ts)</span>
                <input
                  type="checkbox"
                  checked={smartBarrels}
                  onChange={(e) => setSmartBarrels(e.target.checked)}
                  className="accent-emerald-500"
                />
              </label>
              <label className="flex items-center justify-between text-zinc-300 cursor-pointer">
                <span>Redact API keys &amp; secrets</span>
                <input
                  type="checkbox"
                  checked={redactSecrets}
                  onChange={(e) => setRedactSecrets(e.target.checked)}
                  className="accent-emerald-500"
                />
              </label>
            </div>

            <div className="max-h-80 space-y-1 overflow-y-auto pr-1">
              {codeFiles.map((filePath) => {
                const isEntry = entries.includes(filePath);
                const includedFile = result.files.find((f) => f.path === filePath);
                return (
                  <button
                    key={filePath}
                    type="button"
                    onClick={() => toggleEntry(filePath)}
                    className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left font-mono text-xs transition cursor-pointer ${
                      isEntry
                        ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                        : includedFile
                          ? 'border-cyan-500/30 bg-cyan-500/5 text-cyan-200 hover:border-zinc-700'
                          : 'border-transparent bg-zinc-950/60 text-zinc-400 hover:border-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    <span className="flex items-center gap-1.5 truncate">
                      <FileCode2 className="h-3.5 w-3.5 shrink-0 opacity-75" />
                      <span className="truncate">{filePath}</span>
                    </span>
                    <span className="shrink-0 text-[10px] opacity-80">
                      {isEntry ? 'ENTRY' : includedFile ? `d${includedFile.depth}` : ''}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Right column: Treemap + Prompt Preview */}
          <div className="space-y-5 lg:col-span-8">
            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
              <h2 className="mb-3 text-sm font-semibold">Visual Token Treemap</h2>
              <TokenTreemap items={treemapItems} onToggleEntry={toggleEntry} />
            </div>

            <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold">Prompt Output</h2>
                  <div className="flex rounded-lg border border-zinc-800 bg-zinc-950 p-0.5 text-xs">
                    {(['xml', 'markdown', 'json'] as OutputFormat[]).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => setFormat(fmt)}
                        className={`rounded-md px-2.5 py-1 uppercase cursor-pointer ${
                          format === fmt
                            ? 'bg-zinc-800 font-semibold text-emerald-300'
                            : 'text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 cursor-pointer"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? 'Copied!' : 'Copy Prompt'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-1.5 text-xs font-medium text-zinc-200 hover:border-zinc-500 cursor-pointer"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                </div>
              </div>

              <pre className="max-h-96 overflow-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3.5 font-mono text-xs leading-relaxed text-zinc-300">
                {result.output.slice(0, 18000)}
                {result.output.length > 18000 &&
                  `\n\n... [Preview truncated at 18,000 chars — Copy or Download for full ${result.output.length.toLocaleString()} chars]`}
              </pre>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

export default App;
