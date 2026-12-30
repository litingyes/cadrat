import type { BlockAttrs, BlockType, HeadingLevel } from './types.js';

export interface BlockShortcutMatch {
  type: BlockType;
  attrs: BlockAttrs;
  /** Length of the Markdown prefix to strip from the start of the block. */
  prefixLength: number;
}

/**
 * Detects block-level Markdown shortcuts typed at the beginning of a paragraph block.
 * `textBeforeCaret` is the slice [0, caretOffset).
 */
export function detectBlockShortcut(textBeforeCaret: string): BlockShortcutMatch | null {
  const heading = /^(#{1,3}) $/.exec(textBeforeCaret);
  if (heading) {
    return {
      type: 'heading',
      attrs: { level: heading[1]!.length as HeadingLevel },
      prefixLength: textBeforeCaret.length,
    };
  }

  const task = /^-\s\[([ xX])\] $/.exec(textBeforeCaret);
  if (task) {
    return {
      type: 'task',
      attrs: { checked: task[1]!.toLowerCase() === 'x' },
      prefixLength: textBeforeCaret.length,
    };
  }

  if (/^[-*] $/.test(textBeforeCaret)) {
    return {
      type: 'bullet',
      attrs: {},
      prefixLength: textBeforeCaret.length,
    };
  }

  if (/^\d+\. $/.test(textBeforeCaret)) {
    return {
      type: 'ordered',
      attrs: {},
      prefixLength: textBeforeCaret.length,
    };
  }

  if (textBeforeCaret === '> ') {
    return {
      type: 'quote',
      attrs: {},
      prefixLength: textBeforeCaret.length,
    };
  }

  const codeFence = /^```([A-Za-z0-9_+-]*) $/.exec(textBeforeCaret);
  if (codeFence) {
    const lang = codeFence[1];
    return {
      type: 'code',
      attrs: lang ? { language: lang } : {},
      prefixLength: textBeforeCaret.length,
    };
  }

  return null;
}
