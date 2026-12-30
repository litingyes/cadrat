import type { BlockAttrs, BlockType, InlineRun } from '@cadrat/core';

export interface ParsedBlock {
  type: BlockType;
  attrs: BlockAttrs;
  runs: InlineRun[];
  text: string;
}

const SAFE_URL_RE = /^(https?:|mailto:)/i;

export function sanitizeHref(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!SAFE_URL_RE.test(trimmed)) return null;
  return trimmed;
}
