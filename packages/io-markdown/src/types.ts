import { sanitizeHref, type BlockAttrs, type BlockType, type InlineRun } from '@cadrat/core';

export interface ParsedBlock {
  type: BlockType;
  attrs: BlockAttrs;
  runs: InlineRun[];
  text: string;
  depth?: number;
}

export { sanitizeHref };
