import { encode } from 'gpt-tokenizer';
import type { ModelPreset } from './types.js';

export const MODEL_PRESETS: ModelPreset[] = [
  {
    id: 'compact-32k',
    name: 'Focused Slice (32k)',
    provider: 'General',
    contextLimit: 32_000,
    recommendedBudget: 28_000,
    note: 'Best accuracy & lowest cost for single-bug or feature slicing',
  },
  {
    id: 'gpt-4o',
    name: 'GPT-4o / o3 (128k)',
    provider: 'OpenAI',
    contextLimit: 128_000,
    recommendedBudget: 100_000,
    note: 'OpenAI standard context window (leaves headroom for response)',
  },
  {
    id: 'claude-sonnet',
    name: 'Claude Sonnet / Opus (200k)',
    provider: 'Anthropic',
    contextLimit: 200_000,
    recommendedBudget: 160_000,
    note: 'Anthropic 200k window (BPE estimate; Claude tokenizer varies slightly)',
  },
  {
    id: 'gemini-pro',
    name: 'Gemini 2.5 Pro (1M)',
    provider: 'Google',
    contextLimit: 1_000_000,
    recommendedBudget: 800_000,
    note: 'Large-context window (BPE estimate; Gemini SentencePiece varies slightly)',
  },
];

/**
 * Estimates token count using BPE encoding (`gpt-tokenizer` o200k/cl100k family).
 * Treated strictly as an estimate across vendors (OpenAI, Claude, Gemini differ slightly).
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  // Guard extremely huge minified blobs (>1.5MB) with fast heuristic to keep UI responsive
  if (text.length > 1_500_000) {
    return Math.ceil(text.length / 3.6);
  }
  return encode(text).length;
}

export function parseBudget(raw: string | number): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) {
      throw new Error(`Invalid token budget: ${raw}`);
    }
    return Math.floor(raw);
  }

  const trimmed = raw.trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(k|m)?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid token budget "${raw}". Use e.g. 30k, 128000, or 1m.`);
  }

  const value = Number(match[1]);
  const unit = match[2];
  const multiplier = unit === 'm' ? 1_000_000 : unit === 'k' ? 1_000 : 1;
  const result = Math.floor(value * multiplier);
  if (!Number.isFinite(result) || result <= 0) {
    throw new Error(`Invalid token budget: "${raw}"`);
  }
  return result;
}

export function formatTokenCount(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2)}M`;
  }
  if (tokens >= 10_000) {
    return `${(tokens / 1_000).toFixed(1)}k`;
  }
  return tokens.toLocaleString('en-US');
}
