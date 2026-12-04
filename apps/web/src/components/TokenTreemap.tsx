import React, { useMemo } from 'react';
import { formatTokenCount, isCodeFile } from '@reposlice/core/meta';

export interface TreemapItem {
  path: string;
  tokens: number;
  status: 'entry' | 'included' | 'budget_exceeded' | 'depth_limit' | 'unreached';
  depth?: number;
}

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  item: TreemapItem;
}

function layoutTreemap(
  items: TreemapItem[],
  x: number,
  y: number,
  w: number,
  h: number,
): Rect[] {
  if (items.length === 0 || w <= 0 || h <= 0) return [];
  if (items.length === 1) {
    return [{ x, y, w, h, item: items[0] }];
  }

  const total = items.reduce((s, it) => s + Math.max(1, it.tokens), 0);
  let halfSum = 0;
  let splitIdx = 1;
  for (let i = 0; i < items.length - 1; i++) {
    halfSum += Math.max(1, items[i].tokens);
    splitIdx = i + 1;
    if (halfSum >= total * 0.5) break;
  }

  const first = items.slice(0, splitIdx);
  const rest = items.slice(splitIdx);
  const ratio = halfSum / total;

  if (w >= h) {
    const w1 = w * ratio;
    return [
      ...layoutTreemap(first, x, y, w1, h),
      ...layoutTreemap(rest, x + w1, y, w - w1, h),
    ];
  }
  const h1 = h * ratio;
  return [
    ...layoutTreemap(first, x, y, w, h1),
    ...layoutTreemap(rest, x, y + h1, w, h - h1),
  ];
}

const STATUS_STYLES: Record<TreemapItem['status'], string> = {
  entry: 'bg-emerald-500/25 border-emerald-400/70 hover:bg-emerald-500/35 text-emerald-100',
  included: 'bg-cyan-500/20 border-cyan-400/50 hover:bg-cyan-500/30 text-cyan-100',
  budget_exceeded: 'bg-amber-500/20 border-amber-400/60 hover:bg-amber-500/30 text-amber-100',
  depth_limit: 'bg-indigo-500/15 border-indigo-400/40 hover:bg-indigo-500/25 text-indigo-200',
  unreached: 'bg-zinc-800/70 border-zinc-700/70 hover:bg-zinc-800 text-zinc-400',
};

interface Props {
  items: TreemapItem[];
  onToggleEntry: (path: string) => void;
}

export const TokenTreemap: React.FC<Props> = ({ items, onToggleEntry }) => {
  const rects = useMemo(() => {
    const sorted = [...items]
      .filter((i) => i.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 48); // Keep treemap legible
    return layoutTreemap(sorted, 0, 0, 100, 100);
  }, [items]);

  const totalTokens = useMemo(
    () => items.reduce((sum, i) => sum + i.tokens, 0),
    [items],
  );

  if (rects.length === 0) {
    return (
      <div className="flex h-64 items-center justify-center rounded-xl border border-zinc-800 bg-zinc-900/40 text-sm text-zinc-500">
        Load a repository to inspect its token footprint treemap.
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="relative h-72 w-full overflow-hidden rounded-xl border border-zinc-800 bg-zinc-950 p-1">
        {rects.map(({ x, y, w, h, item }) => {
          const pct = totalTokens > 0 ? ((item.tokens / totalTokens) * 100).toFixed(1) : '0.0';
          const shortName = item.path.split('/').pop() ?? item.path;
          const clickable = isCodeFile(item.path);
          const showText = w > 11 && h > 14;
          const showMeta = w > 18 && h > 22;

          return (
            <button
              key={item.path}
              type="button"
              disabled={!clickable}
              onClick={() => clickable && onToggleEntry(item.path)}
              title={`${item.path}\n~${formatTokenCount(item.tokens)} est. tokens (${pct}%)\nStatus: ${item.status}${clickable ? '\nClick to toggle as --entry' : ''}`}
              style={{
                left: `${x}%`,
                top: `${y}%`,
                width: `${w}%`,
                height: `${h}%`,
              }}
              className={`absolute flex flex-col justify-between overflow-hidden rounded border p-1.5 text-left transition-colors ${STATUS_STYLES[item.status]} ${clickable ? 'cursor-pointer' : 'cursor-default opacity-80'}`}
            >
              {showText && (
                <span className="truncate font-mono text-[11px] font-medium leading-tight">
                  {shortName}
                </span>
              )}
              {showMeta && (
                <span className="truncate font-mono text-[10px] opacity-75">
                  ~{formatTokenCount(item.tokens)} ({pct}%)
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center gap-4 text-[11px] text-zinc-400">
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400/80" /> Entry (--entry)
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-cyan-400/70" /> Sliced dependency
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-amber-400/70" /> Budget capped
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-indigo-400/60" /> Depth stopped
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-zinc-700" /> Unreached / trimmed
        </span>
        <span className="ml-auto text-zinc-500">Click any TS/JS block to toggle entry</span>
      </div>
    </div>
  );
};
