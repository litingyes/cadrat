import { normalizeRuns, type BlockAttrs, type BlockType, type HeadingLevel, type InlineMarks, type InlineRun } from '@cadrat/core';
import { sanitizeHref, type ParsedBlock } from './types.js';

function decodeEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&amp;/gi, '&');
}

function getAttr(attrStr: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(attrStr);
  if (!m) return undefined;
  return decodeEntities(m[1] ?? m[2] ?? m[3] ?? '');
}

function isGoogleDocsNormalBold(styleAttr: string | undefined): boolean {
  if (!styleAttr) return false;
  const m = /font-weight\s*:\s*([^;]+)/i.exec(styleAttr);
  if (!m) return false;
  const v = m[1]!.trim().toLowerCase();
  return v === 'normal' || v === '400' || v === '300';
}

function isBoldStyle(styleAttr: string | undefined): boolean {
  if (!styleAttr) return false;
  const m = /font-weight\s*:\s*([^;]+)/i.exec(styleAttr);
  if (!m) return false;
  const v = m[1]!.trim().toLowerCase();
  return v === 'bold' || v === 'bolder' || parseInt(v, 10) >= 600;
}

function isItalicStyle(styleAttr: string | undefined): boolean {
  if (!styleAttr) return false;
  return /font-style\s*:\s*italic/i.test(styleAttr);
}

interface MarkFrame {
  tag: string;
  mark?: Partial<InlineMarks>;
}

/**
 * Pure-TS HTML clipboard tokenizer & sanitizer (zero DOMParser, zero innerHTML).
 * Strips dangerous tags/attributes/inline styles while preserving semantic block structure
 * and safe inline formatting (handles Google Docs, Word/Office, Notion, and WeChat quirks).
 */
export function parseClipboardHtml(html: string): ParsedBlock[] {
  // Strip comments and non-content elements completely before tokenizing.
  let cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|meta|link|noscript|title|xml|object|embed|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|style|head|meta|link|noscript|title|xml|object|embed|iframe)\b[^>]*\/?>/gi, '')
    .replace(/<\/?o:p\b[^>]*>/gi, '');

  const blocks: ParsedBlock[] = [];
  let currentType: BlockType = 'paragraph';
  let currentAttrs: BlockAttrs = {};
  let currentRuns: InlineRun[] = [];
  const listStack: ('bullet' | 'ordered')[] = [];
  const markStack: MarkFrame[] = [];
  let inPre = false;

  const activeMarks = (): InlineMarks => {
    const out: InlineMarks = {};
    for (const frame of markStack) {
      if (!frame.mark) continue;
      if (frame.mark.bold) out.bold = true;
      if (frame.mark.italic) out.italic = true;
      if (frame.mark.code) out.code = true;
      if (frame.mark.link) out.link = frame.mark.link;
    }
    return out;
  };

  const flushBlock = (force = false) => {
    const runs = normalizeRuns(currentRuns);
    const text = runs.map((r) => r.text).join('');
    const normalizedText = inPre ? text : text.replace(/\s+/g, ' ').trim();
    if (normalizedText.length > 0 || force) {
      const finalRuns = inPre ? runs : trimRuns(runs);
      const finalText = finalRuns.map((r) => r.text).join('');
      if (finalText.length > 0 || force) {
        blocks.push({
          type: currentType,
          attrs: { ...currentAttrs },
          runs: finalRuns,
          text: finalText,
        });
      }
    }
    currentType = 'paragraph';
    currentAttrs = {};
    currentRuns = [];
  };

  const pushText = (rawText: string) => {
    const decoded = decodeEntities(rawText);
    const text = inPre ? decoded : decoded.replace(/\r?\n+/g, ' ');
    if (text.length === 0) return;
    const marks = activeMarks();
    currentRuns.push(Object.keys(marks).length > 0 ? { text, marks } : { text });
  };

  const tokenRe = /<(\/?)([a-zA-Z0-9:-]+)([^>]*)>|([^<]+)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(cleaned)) !== null) {
    if (match[4] !== undefined) {
      pushText(match[4]);
      continue;
    }

    const isClosing = match[1] === '/';
    const tag = match[2]!.toLowerCase();
    const attrs = match[3] ?? '';
    const isSelfClosing = /\/\s*$/.test(attrs) || tag === 'br' || tag === 'hr' || tag === 'input';

    if (tag === 'ul') {
      if (!isClosing) {
        flushBlock();
        listStack.push('bullet');
      } else {
        flushBlock();
        listStack.pop();
      }
      continue;
    }
    if (tag === 'ol') {
      if (!isClosing) {
        flushBlock();
        listStack.push('ordered');
      } else {
        flushBlock();
        listStack.pop();
      }
      continue;
    }

    if (tag === 'br') {
      if (inPre) {
        pushText('\n');
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'input' && !isClosing) {
      const inputType = getAttr(attrs, 'type')?.toLowerCase();
      if (inputType === 'checkbox' && currentType === 'bullet') {
        currentType = 'task';
        currentAttrs = { checked: /\bchecked\b/i.test(attrs) };
      }
      continue;
    }

    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
      if (!isClosing) {
        flushBlock();
        const level = Math.min(3, parseInt(tag[1]!, 10)) as HeadingLevel;
        currentType = 'heading';
        currentAttrs = { level };
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'tr') {
      if (!isClosing) {
        flushBlock();
        if (listStack.length > 0 && currentRuns.length === 0 && tag === 'p') {
          currentType = listStack[listStack.length - 1]!;
        }
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'li') {
      if (!isClosing) {
        flushBlock();
        currentType = listStack[listStack.length - 1] ?? 'bullet';
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'blockquote') {
      if (!isClosing) {
        flushBlock();
        currentType = 'quote';
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'pre') {
      if (!isClosing) {
        flushBlock();
        currentType = 'code';
        inPre = true;
      } else {
        flushBlock();
        inPre = false;
      }
      continue;
    }

    // Inline formatting tags
    if (!isClosing && !isSelfClosing) {
      const styleAttr = getAttr(attrs, 'style');
      if (tag === 'strong' || tag === 'b') {
        const mark = tag === 'b' && isGoogleDocsNormalBold(styleAttr) ? undefined : { bold: true };
        markStack.push({ tag, mark });
      } else if (tag === 'em' || tag === 'i') {
        markStack.push({ tag, mark: { italic: true } });
      } else if (tag === 'code') {
        markStack.push({ tag, mark: inPre ? undefined : { code: true } });
      } else if (tag === 'a') {
        const safe = sanitizeHref(getAttr(attrs, 'href'));
        markStack.push({ tag, mark: safe ? { link: safe } : undefined });
      } else if (tag === 'span') {
        const mark: Partial<InlineMarks> = {};
        if (isBoldStyle(styleAttr)) mark.bold = true;
        if (isItalicStyle(styleAttr)) mark.italic = true;
        markStack.push({ tag, mark: Object.keys(mark).length > 0 ? mark : undefined });
      }
    } else if (isClosing) {
      for (let i = markStack.length - 1; i >= 0; i--) {
        if (markStack[i]!.tag === tag) {
          markStack.splice(i, 1);
          break;
        }
      }
    }
  }

  flushBlock();
  return blocks;
}

function trimRuns(runs: InlineRun[]): InlineRun[] {
  const collapsed: InlineRun[] = [];
  let prevEndedSpace = true;
  for (const run of runs) {
    let text = run.text.replace(/\s+/g, ' ');
    if (prevEndedSpace) {
      text = text.replace(/^ +/, '');
    }
    if (text.length === 0) continue;
    prevEndedSpace = text.endsWith(' ');
    collapsed.push(run.marks ? { text, marks: run.marks } : { text });
  }
  while (collapsed.length > 0) {
    const last = collapsed[collapsed.length - 1]!;
    const trimmed = last.text.replace(/ +$/, '');
    if (trimmed.length === 0) {
      collapsed.pop();
    } else {
      last.text = trimmed;
      break;
    }
  }
  return normalizeRuns(collapsed);
}
