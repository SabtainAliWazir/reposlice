import { encode } from 'gpt-tokenizer';
export { formatTokenCount, MODEL_PRESETS, parseBudget } from './meta.js';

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
