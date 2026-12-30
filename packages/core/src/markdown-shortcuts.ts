import { createDefaultTableData } from './table-utils.js';
import type { BlockAttrs, BlockType, CalloutTone, HeadingLevel } from './types.js';

export interface BlockShortcutMatch {
  type: BlockType;
  attrs: BlockAttrs;
  /** Length of the Markdown prefix to strip from the start of the block. */
  prefixLength: number;
}

export interface InlineShortcutMatch {
  mark: 'bold' | 'italic' | 'strike' | 'code' | 'highlight';
  /** Start offset in textBeforeCaret of the opening delimiter. */
  start: number;
  /** Unwrapped text content to replace [start, textBeforeCaret.length). */
  content: string;
}

/**
 * Detects block-level Markdown shortcuts typed at the beginning of a paragraph block.
 * `textBeforeCaret` is the slice [0, caretOffset).
 */
export function detectBlockShortcut(textBeforeCaret: string): BlockShortcutMatch | null {
  const heading = /^(#{1,6}) $/.exec(textBeforeCaret);
  if (heading) {
    return {
      type: 'heading',
      attrs: { level: heading[1]!.length as HeadingLevel },
      prefixLength: textBeforeCaret.length,
    };
  }

  const task = /^(?:-\s)?\[([ xX]?)\] $/.exec(textBeforeCaret);
  if (task) {
    return {
      type: 'task',
      attrs: { checked: (task[1] ?? '').toLowerCase() === 'x' },
      prefixLength: textBeforeCaret.length,
    };
  }

  if (/^[-*+] $/.test(textBeforeCaret)) {
    return {
      type: 'bullet',
      attrs: {},
      prefixLength: textBeforeCaret.length,
    };
  }

  const ordered = /^(\d+)\. $/.exec(textBeforeCaret);
  if (ordered) {
    const startNum = Number(ordered[1]);
    return {
      type: 'ordered',
      attrs: startNum === 1 ? {} : { start: startNum },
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

  if (/^(?:---|\*\*\*|___) $/.test(textBeforeCaret)) {
    return {
      type: 'divider',
      attrs: {},
      prefixLength: textBeforeCaret.length,
    };
  }

  if (textBeforeCaret === '>>> ') {
    return {
      type: 'details',
      attrs: { open: true },
      prefixLength: textBeforeCaret.length,
    };
  }

  if (textBeforeCaret === '$$ ') {
    return {
      type: 'math',
      attrs: { display: 'block' },
      prefixLength: textBeforeCaret.length,
    };
  }

  const callout = /^:::(info|warning|tip|danger|note)? $/.exec(textBeforeCaret);
  if (callout) {
    return {
      type: 'callout',
      attrs: { tone: (callout[1] as CalloutTone | undefined) ?? 'info' },
      prefixLength: textBeforeCaret.length,
    };
  }

  if (textBeforeCaret === '|table| ') {
    return {
      type: 'table',
      attrs: { table: createDefaultTableData(3, 3, true) },
      prefixLength: textBeforeCaret.length,
    };
  }

  return null;
}

/**
 * Detects inline Markdown input rules when closing a delimiter (`*`, `~`, `=`, `` ` ``).
 */
export function detectInlineShortcut(textBeforeCaret: string): InlineShortcutMatch | null {
  if (textBeforeCaret.length < 3) return null;

  const bold = /(?:^|[^*])(\*\*([^\s*](?:[^*]*[^\s*])?)\*\*)$/.exec(textBeforeCaret);
  if (bold?.[1] && bold[2]) {
    return {
      mark: 'bold',
      start: textBeforeCaret.length - bold[1].length,
      content: bold[2],
    };
  }

  const strike = /(?:^|[^~])(~~([^\s~](?:[^~]*[^\s~])?)~~)$/.exec(textBeforeCaret);
  if (strike?.[1] && strike[2]) {
    return {
      mark: 'strike',
      start: textBeforeCaret.length - strike[1].length,
      content: strike[2],
    };
  }

  const highlight = /(?:^|[^=])(==([^\s=](?:[^=]*[^\s=])?)==)$/.exec(textBeforeCaret);
  if (highlight?.[1] && highlight[2]) {
    return {
      mark: 'highlight',
      start: textBeforeCaret.length - highlight[1].length,
      content: highlight[2],
    };
  }

  if (!textBeforeCaret.endsWith('```') && !textBeforeCaret.endsWith('``')) {
    const code = /(?:^|[^`])(`([^`\n]+)`)$/.exec(textBeforeCaret);
    if (code?.[1] && code[2]) {
      return {
        mark: 'code',
        start: textBeforeCaret.length - code[1].length,
        content: code[2],
      };
    }
  }

  // Opening `*` must NOT be preceded by `*` so typing `**bold**` never triggers italic prematurely.
  const italic = /(?:^|[^*])(\*([^\s*](?:[^*]*[^\s*])?)\*)$/.exec(textBeforeCaret);
  if (italic?.[1] && italic[2]) {
    return {
      mark: 'italic',
      start: textBeforeCaret.length - italic[1].length,
      content: italic[2],
    };
  }

  return null;
}
