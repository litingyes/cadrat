import {
  normalizeRuns,
  normalizeTableData,
  sanitizeCssColor,
  sanitizeEmbedUrl,
  sanitizeHref,
  sanitizeMediaUrl,
  tableDataToPlainText,
  type BlockAttrs,
  type BlockType,
  type CalloutTone,
  type HeadingLevel,
  type InlineMarks,
  type InlineRun,
  type TableCellAlign,
  type TableCellData,
  type TextAlign,
} from '@cadrat/core';
import type { ParsedBlock } from './types.js';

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

function getStyleProp(styleAttr: string | undefined, prop: string): string | undefined {
  if (!styleAttr) return undefined;
  const re = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, 'i');
  const m = re.exec(styleAttr);
  return m?.[1]?.trim();
}

function isGoogleDocsNormalBold(styleAttr: string | undefined): boolean {
  const v = getStyleProp(styleAttr, 'font-weight')?.toLowerCase();
  if (!v) return false;
  return v === 'normal' || v === '400' || v === '300';
}

function isBoldStyle(styleAttr: string | undefined): boolean {
  const v = getStyleProp(styleAttr, 'font-weight')?.toLowerCase();
  if (!v) return false;
  return v === 'bold' || v === 'bolder' || parseInt(v, 10) >= 600;
}

function isItalicStyle(styleAttr: string | undefined): boolean {
  const v = getStyleProp(styleAttr, 'font-style')?.toLowerCase();
  return v === 'italic' || v === 'oblique';
}

function extractAlign(attrs: string): TextAlign | undefined {
  const fromStyle = getStyleProp(getAttr(attrs, 'style'), 'text-align')?.toLowerCase();
  const fromAttr = getAttr(attrs, 'align')?.toLowerCase();
  const val = fromStyle ?? fromAttr;
  if (val === 'left' || val === 'center' || val === 'right' || val === 'justify') {
    return val;
  }
  return undefined;
}

function extractTableCellAlign(attrs: string): TableCellAlign {
  const a = extractAlign(attrs);
  if (a === 'left' || a === 'center' || a === 'right') return a;
  return null;
}

interface MarkFrame {
  tag: string;
  mark?: Partial<InlineMarks>;
}

const VALID_CALLOUT_TONES = new Set<CalloutTone>(['info', 'warning', 'tip', 'danger', 'note']);

/**
 * Pure-TS HTML clipboard tokenizer & sanitizer (zero DOMParser, zero innerHTML).
 * Strips dangerous tags/attributes/inline styles while preserving semantic block structure
 * and safe inline formatting (handles Google Docs, Word/Office, Notion, and WeChat quirks).
 */
export function parseClipboardHtml(html: string): ParsedBlock[] {
  // Strip comments and non-content elements completely before tokenizing.
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(
      /<(script|style|head|meta|link|noscript|title|xml|object|embed|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi,
      '',
    )
    .replace(
      /<(script|style|head|meta|link|noscript|title|xml|object|embed|iframe)\b[^>]*\/?>/gi,
      '',
    )
    .replace(/<\/?o:p\b[^>]*>/gi, '');

  const blocks: ParsedBlock[] = [];
  let currentType: BlockType = 'paragraph';
  let currentAttrs: BlockAttrs = {};
  let currentRuns: InlineRun[] = [];
  let currentDepth = 0;

  const listStack: { kind: 'bullet' | 'ordered'; start?: number; emittedFirst: boolean }[] = [];
  const markStack: MarkFrame[] = [];
  let inPre = false;
  let inMath = false;
  let detailsDepth = 0;
  let inSummary = false;
  let pendingDetailsBlock: ParsedBlock | null = null;
  let inFigure = false;
  let figureImageBlock: ParsedBlock | null = null;
  let inFigcaption = false;
  let figcaptionText = '';

  // Table state
  let inTable = false;
  let tableHeaderRow = false;
  let tableInThead = false;
  let tableRows: TableCellData[][] = [];
  let tableColAligns: TableCellAlign[] = [];
  let currentTableRow: TableCellData[] | null = null;
  let currentCellText = '';
  let currentCellColspan: number | undefined;
  let currentCellRowspan: number | undefined;
  let inTableCell = false;

  const activeDepth = () => {
    const listDepth = listStack.length > 0 ? listStack.length - 1 : 0;
    return detailsDepth + listDepth;
  };

  const activeMarks = (): InlineMarks => {
    const out: InlineMarks = {};
    for (const frame of markStack) {
      if (!frame.mark) continue;
      if (frame.mark.bold) out.bold = true;
      if (frame.mark.italic) out.italic = true;
      if (frame.mark.strike) out.strike = true;
      if (frame.mark.underline) out.underline = true;
      if (frame.mark.code) out.code = true;
      if (frame.mark.highlight) out.highlight = frame.mark.highlight;
      if (frame.mark.subscript) out.subscript = true;
      if (frame.mark.superscript) out.superscript = true;
      if (frame.mark.color) out.color = frame.mark.color;
      if (frame.mark.link) out.link = frame.mark.link;
    }
    return out;
  };

  const flushBlock = (force = false) => {
    if (inTable) return;
    const runs = normalizeRuns(currentRuns);
    const text = runs.map((r) => r.text).join('');
    const preserveWs = inPre || inMath;
    const normalizedText = preserveWs ? text : text.replace(/\s+/g, ' ').trim();
    if (normalizedText.length > 0 || force) {
      const finalRuns = preserveWs ? runs : trimRuns(runs);
      const finalText = finalRuns.map((r) => r.text).join('');
      if (finalText.length > 0 || force) {
        const blk: ParsedBlock = {
          type: currentType,
          attrs: { ...currentAttrs },
          runs: finalRuns,
          text: finalText,
          ...(currentDepth > 0 ? { depth: currentDepth } : {}),
        };
        blocks.push(blk);
      }
    }
    currentType = 'paragraph';
    currentAttrs = {};
    currentRuns = [];
    currentDepth = detailsDepth;
  };

  const pushText = (rawText: string, preserveNewline = false) => {
    const decoded = decodeEntities(rawText);
    if (inFigcaption) {
      figcaptionText += decoded;
      return;
    }
    if (inTableCell) {
      currentCellText += decoded.replace(/\r?\n+/g, ' ');
      return;
    }
    if (inSummary && pendingDetailsBlock) {
      pendingDetailsBlock.text += decoded.replace(/\r?\n+/g, ' ');
      return;
    }
    const text =
      inPre || inMath || preserveNewline ? decoded : decoded.replace(/\r?\n+/g, ' ');
    if (text.length === 0) return;
    const marks = activeMarks();
    currentRuns.push(Object.keys(marks).length > 0 ? { text, marks } : { text });
  };

  const flushTable = () => {
    if (!inTable) return;
    if (inTableCell && currentTableRow) {
      currentTableRow.push({
        text: currentCellText.trim(),
        ...(currentCellColspan && currentCellColspan > 1 ? { colspan: currentCellColspan } : {}),
        ...(currentCellRowspan && currentCellRowspan > 1 ? { rowspan: currentCellRowspan } : {}),
      });
    }
    if (currentTableRow && currentTableRow.length > 0) {
      tableRows.push(currentTableRow);
    }
    if (tableRows.length > 0) {
      const table = normalizeTableData({
        rows: tableRows,
        headerRow: tableHeaderRow,
        colAligns: tableColAligns,
      });
      const text = tableDataToPlainText(table);
      const d = detailsDepth;
      blocks.push({
        type: 'table',
        attrs: { table },
        runs: text.length > 0 ? [{ text }] : [],
        text,
        ...(d > 0 ? { depth: d } : {}),
      });
    }
    inTable = false;
    tableHeaderRow = false;
    tableInThead = false;
    tableRows = [];
    tableColAligns = [];
    currentTableRow = null;
    currentCellText = '';
    currentCellColspan = undefined;
    currentCellRowspan = undefined;
    inTableCell = false;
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
    const isSelfClosing =
      /\/\s*$/.test(attrs) || tag === 'br' || tag === 'hr' || tag === 'input' || tag === 'img';

    // Table parsing
    if (tag === 'table') {
      if (!isClosing) {
        flushBlock();
        inTable = true;
        tableHeaderRow = false;
        tableInThead = false;
        tableRows = [];
        tableColAligns = [];
        currentTableRow = null;
      } else {
        flushTable();
      }
      continue;
    }

    if (inTable) {
      if (tag === 'thead') {
        tableInThead = !isClosing;
        if (!isClosing) tableHeaderRow = true;
        continue;
      }
      if (tag === 'tr') {
        if (!isClosing) {
          currentTableRow = [];
        } else if (currentTableRow && currentTableRow.length > 0) {
          tableRows.push(currentTableRow);
          currentTableRow = null;
        }
        continue;
      }
      if (tag === 'th' || tag === 'td') {
        if (!isClosing) {
          inTableCell = true;
          currentCellText = '';
          const cs = Number(getAttr(attrs, 'colspan'));
          const rs = Number(getAttr(attrs, 'rowspan'));
          currentCellColspan = Number.isFinite(cs) && cs > 1 ? cs : undefined;
          currentCellRowspan = Number.isFinite(rs) && rs > 1 ? rs : undefined;
          if (tag === 'th' && (tableInThead || tableRows.length === 0)) {
            tableHeaderRow = true;
          }
          const colIdx = currentTableRow?.length ?? 0;
          const align = extractTableCellAlign(attrs);
          if (align && !tableColAligns[colIdx]) {
            tableColAligns[colIdx] = align;
          }
        } else if (inTableCell && currentTableRow) {
          currentTableRow.push({
            text: currentCellText.trim(),
            ...(currentCellColspan && currentCellColspan > 1 ? { colspan: currentCellColspan } : {}),
            ...(currentCellRowspan && currentCellRowspan > 1 ? { rowspan: currentCellRowspan } : {}),
          });
          inTableCell = false;
          currentCellText = '';
          currentCellColspan = undefined;
          currentCellRowspan = undefined;
        }
        continue;
      }
      if (tag === 'br' && inTableCell) {
        currentCellText += '\n';
        continue;
      }
      continue;
    }

    // Horizontal rule
    if (tag === 'hr') {
      flushBlock();
      const d = activeDepth();
      blocks.push({
        type: 'divider',
        attrs: {},
        runs: [],
        text: '',
        ...(d > 0 ? { depth: d } : {}),
      });
      continue;
    }

    // Figure & figcaption
    if (tag === 'figure') {
      if (!isClosing) {
        flushBlock();
        inFigure = true;
        figureImageBlock = null;
      } else {
        inFigure = false;
        figureImageBlock = null;
      }
      continue;
    }

    if (tag === 'figcaption') {
      if (!isClosing) {
        inFigcaption = true;
        figcaptionText = '';
      } else {
        inFigcaption = false;
        if (figureImageBlock) {
          const cap = figcaptionText.trim();
          figureImageBlock.text = cap;
          figureImageBlock.runs = cap.length > 0 ? [{ text: cap }] : [];
        }
        figcaptionText = '';
      }
      continue;
    }

    // Image
    if (tag === 'img' && !isClosing) {
      flushBlock();
      const safeSrc = sanitizeMediaUrl(getAttr(attrs, 'src'));
      const alt = getAttr(attrs, 'alt') ?? '';
      const title = getAttr(attrs, 'title');
      const widthAttr = getAttr(attrs, 'width');
      const imgAttrs: BlockAttrs = { src: safeSrc ?? '', alt };
      if (title) imgAttrs.title = title;
      if (widthAttr) {
        const num = Number(widthAttr);
        imgAttrs.width = Number.isFinite(num) && num > 0 ? num : widthAttr;
      }
      const d = activeDepth();
      const imgBlock: ParsedBlock = {
        type: 'image',
        attrs: imgAttrs,
        runs: alt.length > 0 ? [{ text: alt }] : [],
        text: alt,
        ...(d > 0 ? { depth: d } : {}),
      };
      blocks.push(imgBlock);
      if (inFigure) figureImageBlock = imgBlock;
      continue;
    }

    // Video / Audio embeds
    if ((tag === 'video' || tag === 'audio') && !isClosing) {
      flushBlock();
      const safe = sanitizeEmbedUrl(getAttr(attrs, 'src'), tag);
      const poster = tag === 'video' ? sanitizeMediaUrl(getAttr(attrs, 'poster')) : null;
      const title = getAttr(attrs, 'title');
      const embedAttrs: BlockAttrs = {
        kind: safe?.resolvedKind ?? tag,
        src: safe?.url ?? '',
      };
      if (poster) embedAttrs.poster = poster;
      if (title) embedAttrs.title = title;
      const d = activeDepth();
      blocks.push({
        type: 'embed',
        attrs: embedAttrs,
        runs: [],
        text: '',
        ...(d > 0 ? { depth: d } : {}),
      });
      continue;
    }

    // Details & summary
    if (tag === 'details') {
      if (!isClosing) {
        flushBlock();
        const isOpen = /(?:^|\s)open(?:=|\s|$)/i.test(attrs);
        const blk: ParsedBlock = {
          type: 'details',
          attrs: { open: isOpen },
          runs: [],
          text: '',
          ...(detailsDepth > 0 ? { depth: detailsDepth } : {}),
        };
        blocks.push(blk);
        pendingDetailsBlock = blk;
        detailsDepth++;
        currentDepth = detailsDepth;
      } else {
        flushBlock();
        pendingDetailsBlock = null;
        detailsDepth = Math.max(0, detailsDepth - 1);
      }
      continue;
    }

    if (tag === 'summary') {
      if (!isClosing) {
        inSummary = true;
      } else {
        inSummary = false;
        if (pendingDetailsBlock) {
          const cleanText = pendingDetailsBlock.text.trim();
          pendingDetailsBlock.text = cleanText;
          pendingDetailsBlock.runs = cleanText.length > 0 ? [{ text: cleanText }] : [];
        }
      }
      continue;
    }

    // Callout (<aside data-callout="..."> or <div data-type="callout">)
    if (
      !isClosing &&
      ((tag === 'aside' && (getAttr(attrs, 'data-callout') !== undefined || getAttr(attrs, 'data-tone') !== undefined)) ||
        (tag === 'div' && getAttr(attrs, 'data-type')?.toLowerCase() === 'callout'))
    ) {
      flushBlock();
      const rawTone = (getAttr(attrs, 'data-tone') ?? getAttr(attrs, 'data-callout') ?? 'info').toLowerCase();
      const tone: CalloutTone = VALID_CALLOUT_TONES.has(rawTone as CalloutTone)
        ? (rawTone as CalloutTone)
        : 'info';
      currentType = 'callout';
      currentAttrs = { tone };
      currentDepth = activeDepth();
      continue;
    }

    // Math block (<div data-type="math"> or <math>)
    if (tag === 'math' || (tag === 'div' && !isClosing && getAttr(attrs, 'data-type')?.toLowerCase() === 'math')) {
      if (!isClosing) {
        flushBlock();
        currentType = 'math';
        currentAttrs = { display: 'block' };
        currentDepth = activeDepth();
        inMath = true;
      } else {
        flushBlock();
        inMath = false;
      }
      continue;
    }

    // Lists
    if (tag === 'ul') {
      if (!isClosing) {
        flushBlock();
        listStack.push({ kind: 'bullet', emittedFirst: false });
      } else {
        flushBlock();
        listStack.pop();
      }
      continue;
    }

    if (tag === 'ol') {
      if (!isClosing) {
        flushBlock();
        const startAttr = Number(getAttr(attrs, 'start'));
        listStack.push({
          kind: 'ordered',
          start: Number.isFinite(startAttr) && startAttr !== 1 ? startAttr : undefined,
          emittedFirst: false,
        });
      } else {
        flushBlock();
        listStack.pop();
      }
      continue;
    }

    if (tag === 'br') {
      if (inPre || inMath || currentRuns.length > 0) {
        pushText('\n', true);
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
        const level = parseInt(tag[1]!, 10) as HeadingLevel;
        const align = extractAlign(attrs);
        currentType = 'heading';
        currentAttrs = align ? { level, align } : { level };
        currentDepth = activeDepth();
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'aside') {
      if (!isClosing) {
        if (currentRuns.length > 0) flushBlock();
        else currentDepth = activeDepth();
        const align = extractAlign(attrs);
        if (align) currentAttrs.align = align;
        if (listStack.length > 0 && currentRuns.length === 0 && tag === 'p' && currentType === 'paragraph') {
          const top = listStack[listStack.length - 1]!;
          currentType = top.kind;
          if (top.kind === 'ordered' && !top.emittedFirst && top.start !== undefined) {
            currentAttrs.start = top.start;
            top.emittedFirst = true;
          }
          currentDepth = activeDepth();
        }
      } else {
        flushBlock();
        if (tag === 'div' && inMath) {
          inMath = false;
        }
      }
      continue;
    }

    if (tag === 'li') {
      if (!isClosing) {
        flushBlock();
        const top = listStack[listStack.length - 1];
        currentType = top?.kind ?? 'bullet';
        currentAttrs = {};
        if (top?.kind === 'ordered' && !top.emittedFirst && top.start !== undefined) {
          currentAttrs.start = top.start;
          top.emittedFirst = true;
        }
        currentDepth = activeDepth();
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'blockquote') {
      if (!isClosing) {
        flushBlock();
        currentType = 'quote';
        currentDepth = activeDepth();
      } else {
        flushBlock();
      }
      continue;
    }

    if (tag === 'pre') {
      if (!isClosing) {
        flushBlock();
        currentType = 'code';
        currentDepth = activeDepth();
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
      } else if (tag === 's' || tag === 'del' || tag === 'strike') {
        markStack.push({ tag, mark: { strike: true } });
      } else if (tag === 'u') {
        markStack.push({ tag, mark: { underline: true } });
      } else if (tag === 'sub') {
        markStack.push({ tag, mark: { subscript: true } });
      } else if (tag === 'sup') {
        markStack.push({ tag, mark: { superscript: true } });
      } else if (tag === 'mark') {
        const bg = sanitizeCssColor(getStyleProp(styleAttr, 'background-color') ?? getStyleProp(styleAttr, 'background'));
        markStack.push({ tag, mark: { highlight: bg ?? true } });
      } else if (tag === 'code') {
        if (inPre) {
          const cls = getAttr(attrs, 'class') ?? '';
          const langMatch = /(?:^|\s)(?:language|lang)-([A-Za-z0-9_+-]+)/i.exec(cls);
          if (langMatch?.[1]) {
            currentAttrs.language = langMatch[1];
          }
          markStack.push({ tag, mark: undefined });
        } else {
          markStack.push({ tag, mark: { code: true } });
        }
      } else if (tag === 'a') {
        const safe = sanitizeHref(getAttr(attrs, 'href'));
        markStack.push({ tag, mark: safe ? { link: safe } : undefined });
      } else if (tag === 'span') {
        const mark: Partial<InlineMarks> = {};
        if (isBoldStyle(styleAttr)) mark.bold = true;
        if (isItalicStyle(styleAttr)) mark.italic = true;
        const td = getStyleProp(styleAttr, 'text-decoration')?.toLowerCase() ?? '';
        if (td.includes('underline')) mark.underline = true;
        if (td.includes('line-through')) mark.strike = true;
        const fg = sanitizeCssColor(getStyleProp(styleAttr, 'color'));
        if (fg) mark.color = fg;
        const bg = sanitizeCssColor(getStyleProp(styleAttr, 'background-color'));
        if (bg) mark.highlight = bg;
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

  flushTable();
  flushBlock();
  return blocks;
}

function trimRuns(runs: InlineRun[]): InlineRun[] {
  const collapsed: InlineRun[] = [];
  let prevEndedSpace = true;
  for (const run of runs) {
    // Preserve intentional \n hard breaks inside inline text while normalizing spaces.
    let text = run.text.replace(/[ \t\f\v]+/g, ' ');
    if (prevEndedSpace) {
      text = text.replace(/^ +/, '');
    }
    if (text.length === 0) continue;
    prevEndedSpace = text.endsWith(' ') || text.endsWith('\n');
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
