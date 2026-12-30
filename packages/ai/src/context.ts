import {
  estimateTokens,
  serializeAnchoredMarkdown,
  type BlockId,
  type CadratStore,
} from '@cadrat/core';
import type { AgentContextResult } from './types.js';

export interface ExtractAgentContextOptions {
  targetBlockId: BlockId;
  windowBlocks?: number;
  shadowHints?: string[];
}

/**
 * Extracts structured, token-efficient local context around a target block:
 * - heading breadcrumb path (H1 > H2 > H3)
 * - surrounding block slice projected as Anchored Markdown ([b:shortId])
 * - current CRDT frontier snapshot & optional shadow state constraints
 */
export function extractAgentContext(
  store: CadratStore,
  options: ExtractAgentContextOptions,
): AgentContextResult {
  const blocks = store.getBlocks();
  const targetIdx = blocks.findIndex(
    (b) => b.id === options.targetBlockId || b.shortId === options.targetBlockId,
  );
  if (targetIdx === -1) {
    throw new Error(`Target block not found: ${options.targetBlockId}`);
  }

  const targetBlock = blocks[targetIdx]!;
  const headingStack: { level: number; text: string }[] = [];
  for (let i = 0; i <= targetIdx; i++) {
    const blk = blocks[i]!;
    if (blk.type === 'heading') {
      const level = blk.attrs.level ?? 1;
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.level >= level) {
        headingStack.pop();
      }
      headingStack.push({ level, text: blk.text });
    }
  }
  const headingPath = headingStack.map((h) => h.text);

  const radius = Math.max(0, options.windowBlocks ?? 2);
  const startIdx = Math.max(0, targetIdx - radius);
  const endIdx = Math.min(blocks.length - 1, targetIdx + radius);
  const slice = blocks.slice(startIdx, endIdx + 1);
  const anchoredMarkdown = serializeAnchoredMarkdown(slice);

  const tokenText = [
    headingPath.join(' > '),
    anchoredMarkdown,
    ...(options.shadowHints ?? []),
  ]
    .filter(Boolean)
    .join('\n');

  return {
    headingPath,
    targetBlockId: targetBlock.id,
    surroundingBlockIds: slice.map((b) => b.id),
    anchoredMarkdown,
    frontier: store.getFrontier(),
    estimatedTokens: estimateTokens(tokenText),
    shadowHints: options.shadowHints ? [...options.shadowHints] : undefined,
  };
}
