import {
  normalizeRuns,
  normalizeTableData,
  parseGfmTableLines,
  sanitizeEmbedUrl,
  sanitizeHref,
  sanitizeMediaUrl,
  serializeTableToGfm,
  tableDataToPlainText,
  type BlockId,
  type BlockNode,
  type CalloutTone,
  type EmbedKind,
  type HeadingLevel,
  type InlineRun,
} from '@cadrat/core';
import type { ParsedBlock } from './types.js';

const VALID_CALLOUT_TONES = new Set<CalloutTone>(['info', 'warning', 'tip', 'danger', 'note']);
const VALID_EMBED_KINDS = new Set<EmbedKind>(['video', 'audio', 'embed', 'bookmark']);

function parseInlineMarkdown(input: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const tokenRe =
    /`([^`]+)`|\*\*\*([^*]+)\*\*\*|\*\*([^*]+)\*\*|\*([^*]+)\*|~~([^~]+)~~|==([^=]+)==|<u>([\s\S]*?)<\/u>|<sub>([\s\S]*?)<\/sub>|<sup>([\s\S]*?)<\/sup>|\[([^\]]+)\]\(([^)]+)\)/gi;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > cursor) {
      runs.push({ text: input.slice(cursor, match.index) });
    }
    if (match[1] !== undefined) {
      runs.push({ text: match[1], marks: { code: true } });
    } else if (match[2] !== undefined) {
      runs.push({ text: match[2], marks: { bold: true, italic: true } });
    } else if (match[3] !== undefined) {
      runs.push({ text: match[3], marks: { bold: true } });
    } else if (match[4] !== undefined) {
      runs.push({ text: match[4], marks: { italic: true } });
    } else if (match[5] !== undefined) {
      runs.push({ text: match[5], marks: { strike: true } });
    } else if (match[6] !== undefined) {
      runs.push({ text: match[6], marks: { highlight: true } });
    } else if (match[7] !== undefined) {
      runs.push({ text: match[7], marks: { underline: true } });
    } else if (match[8] !== undefined) {
      runs.push({ text: match[8], marks: { subscript: true } });
    } else if (match[9] !== undefined) {
      runs.push({ text: match[9], marks: { superscript: true } });
    } else if (match[10] !== undefined && match[11] !== undefined) {
      const safe = sanitizeHref(match[11]);
      runs.push(safe ? { text: match[10], marks: { link: safe } } : { text: match[10] });
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < input.length) {
    runs.push({ text: input.slice(cursor) });
  }
  return normalizeRuns(runs);
}

function makeDepth(base: number, extra: number): number | undefined {
  const total = base + extra;
  return total > 0 ? total : undefined;
}

export function parseMarkdownToBlocks(markdown: string): ParsedBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: ParsedBlock[] = [];
  let inFence = false;
  let fenceLang = '';
  let fenceDepth = 0;
  let fenceLines: string[] = [];

  let inMath = false;
  let mathDepth = 0;
  let mathLines: string[] = [];

  let detailsDepth = 0;
  let pendingSummary = false;
  let prevOrderedDepth = -1;
  let prevWasOrdered = false;

  const pushBlock = (blk: ParsedBlock) => {
    blocks.push(blk);
    if (blk.type !== 'ordered') {
      prevWasOrdered = false;
      prevOrderedDepth = -1;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;

    if (inFence) {
      const fenceCloseRe = /^\s*```\s*$/;
      if (fenceCloseRe.test(rawLine)) {
        const text = fenceLines.join('\n');
        const d = makeDepth(fenceDepth, 0);
        pushBlock({
          type: 'code',
          attrs: fenceLang ? { language: fenceLang } : {},
          runs: text.length > 0 ? [{ text }] : [],
          text,
          ...(d !== undefined ? { depth: d } : {}),
        });
        inFence = false;
        fenceLang = '';
        fenceDepth = 0;
        fenceLines = [];
      } else {
        fenceLines.push(rawLine);
      }
      continue;
    }

    if (inMath) {
      if (/^\s*\$\$\s*$/.test(rawLine)) {
        const text = mathLines.join('\n');
        const d = makeDepth(mathDepth, 0);
        pushBlock({
          type: 'math',
          attrs: { display: 'block' },
          runs: text.length > 0 ? [{ text }] : [],
          text,
          ...(d !== undefined ? { depth: d } : {}),
        });
        inMath = false;
        mathDepth = 0;
        mathLines = [];
      } else {
        mathLines.push(rawLine);
      }
      continue;
    }

    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      prevWasOrdered = false;
      prevOrderedDepth = -1;
      continue;
    }

    // <details> / </details> container
    const detailsOpen = /^<details(\s+open)?\s*>$/i.exec(trimmed);
    if (detailsOpen) {
      const isOpen = Boolean(detailsOpen[1]);
      let summaryText = '';
      if (i + 1 < lines.length) {
        const sumMatch = /^<summary>([\s\S]*?)<\/summary>$/i.exec(lines[i + 1]!.trim());
        if (sumMatch) {
          summaryText = sumMatch[1] ?? '';
          i++;
        } else {
          pendingSummary = true;
        }
      }
      const runs = parseInlineMarkdown(summaryText);
      const d = makeDepth(detailsDepth, 0);
      pushBlock({
        type: 'details',
        attrs: { open: isOpen },
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      detailsDepth++;
      continue;
    }

    if (/^<\/details>$/i.test(trimmed)) {
      detailsDepth = Math.max(0, detailsDepth - 1);
      pendingSummary = false;
      continue;
    }

    if (pendingSummary) {
      const sumMatch = /^<summary>([\s\S]*?)<\/summary>$/i.exec(trimmed);
      if (sumMatch && blocks.length > 0) {
        const runs = parseInlineMarkdown(sumMatch[1] ?? '');
        const last = blocks[blocks.length - 1]!;
        if (last.type === 'details') {
          last.runs = runs;
          last.text = runs.map((r) => r.text).join('');
          pendingSummary = false;
          continue;
        }
      }
      pendingSummary = false;
    }

    // Measure leading 2-space indent for nested items
    const indentMatch = /^((?:  )+)/.exec(rawLine);
    const lineIndent = indentMatch ? Math.floor(indentMatch[1]!.length / 2) : 0;
    const line = indentMatch ? rawLine.slice(indentMatch[1]!.length) : trimmed;

    // Fenced code block
    const fenceOpen = /^```([A-Za-z0-9_+-]*)\s*$/.exec(line);
    if (fenceOpen) {
      inFence = true;
      fenceLang = fenceOpen[1] ?? '';
      fenceDepth = detailsDepth + lineIndent;
      fenceLines = [];
      continue;
    }

    // Single-line display math: $$ expr $$
    const singleMath = /^\$\$\s*(.+?)\s*\$\$$/.exec(line);
    if (singleMath) {
      const text = singleMath[1]!;
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'math',
        attrs: { display: 'block' },
        runs: text.length > 0 ? [{ text }] : [],
        text,
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Multi-line display math opener: $$
    if (/^\$\$\s*$/.test(line)) {
      inMath = true;
      mathDepth = detailsDepth + lineIndent;
      mathLines = [];
      continue;
    }

    // GFM pipe table
    if (line.includes('|') && i + 1 < lines.length) {
      const candidateLines = [line];
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim().includes('|')) {
        candidateLines.push(lines[j]!.trim());
        j++;
      }
      const table = parseGfmTableLines(candidateLines);
      if (table) {
        const text = tableDataToPlainText(table);
        const d = makeDepth(detailsDepth, lineIndent);
        pushBlock({
          type: 'table',
          attrs: { table },
          runs: text.length > 0 ? [{ text }] : [],
          text,
          ...(d !== undefined ? { depth: d } : {}),
        });
        i = j - 1;
        continue;
      }
    }

    // Divider
    if (/^(?:---|\*\*\*|___)\s*$/.test(line)) {
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'divider',
        attrs: {},
        runs: [],
        text: '',
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Headings H1-H6
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const runs = parseInlineMarkdown(heading[2]!);
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'heading',
        attrs: { level: heading[1]!.length as HeadingLevel },
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Standalone image: ![alt](src) or ![alt](src "title")
    const image = /^!\[([^\]]*)\]\(([^)\s"]+)(?:\s+"([^"]*)")?\)\s*$/.exec(line);
    if (image) {
      const safeSrc = sanitizeMediaUrl(image[2]);
      const alt = image[1] ?? '';
      const title = image[3];
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'image',
        attrs: {
          src: safeSrc ?? '',
          alt,
          ...(title ? { title } : {}),
        },
        runs: alt.length > 0 ? [{ text: alt }] : [],
        text: alt,
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Standalone embed: ::kind[title](src)
    const embed = /^::([a-z]+)\[([^\]]*)\]\(([^)]*)\)\s*$/i.exec(line);
    if (embed && VALID_EMBED_KINDS.has(embed[1]!.toLowerCase() as EmbedKind)) {
      const rawKind = embed[1]!.toLowerCase() as EmbedKind;
      const sanitized = sanitizeEmbedUrl(embed[3], rawKind);
      const title = embed[2] ?? '';
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'embed',
        attrs: {
          kind: sanitized?.resolvedKind ?? rawKind,
          src: sanitized?.url ?? '',
          ...(title ? { title } : {}),
        },
        runs: [],
        text: '',
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Callout / GitHub Alert: > [!TONE] body
    const callout = /^>\s\[!([A-Z]+)\]\s?(.*)$/i.exec(line);
    if (callout) {
      const rawTone = callout[1]!.toLowerCase();
      const tone: CalloutTone =
        rawTone === 'caution'
          ? 'danger'
          : VALID_CALLOUT_TONES.has(rawTone as CalloutTone)
            ? (rawTone as CalloutTone)
            : 'info';
      const bodyParts = [callout[2] ?? ''];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1]!.trim()) && !/^>\s\[![A-Z]+\]/i.test(lines[i + 1]!.trim())) {
        bodyParts.push(lines[i + 1]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      const joined = bodyParts.filter((p) => p.length > 0).join('\n');
      const runs = parseInlineMarkdown(joined);
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'callout',
        attrs: { tone },
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Task item
    const task = /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (task) {
      const runs = parseInlineMarkdown(task[2]!);
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'task',
        attrs: { checked: task[1]!.toLowerCase() === 'x' },
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Bullet item
    const bullet = /^[-*+]\s+(.*)$/.exec(line);
    if (bullet) {
      const runs = parseInlineMarkdown(bullet[1]!);
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'bullet',
        attrs: {},
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Ordered item
    const ordered = /^(\d+)\.\s+(.*)$/.exec(line);
    if (ordered) {
      const num = Number(ordered[1]);
      const depthVal = detailsDepth + lineIndent;
      const isRunStart = !prevWasOrdered || prevOrderedDepth !== depthVal;
      const runs = parseInlineMarkdown(ordered[2]!);
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'ordered',
        attrs: isRunStart && num !== 1 ? { start: num } : {},
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      prevWasOrdered = true;
      prevOrderedDepth = depthVal;
      continue;
    }

    // Blockquote
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      const parts = [quote[1]!];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1]!.trim()) && !/^>\s\[![A-Z]+\]/i.test(lines[i + 1]!.trim())) {
        parts.push(lines[i + 1]!.trim().replace(/^>\s?/, ''));
        i++;
      }
      const runs = parseInlineMarkdown(parts.join('\n'));
      const d = makeDepth(detailsDepth, lineIndent);
      pushBlock({
        type: 'quote',
        attrs: {},
        runs,
        text: runs.map((r) => r.text).join(''),
        ...(d !== undefined ? { depth: d } : {}),
      });
      continue;
    }

    // Paragraph (supports trailing `\` or two-space hard-break continuation lines)
    const paraLines: string[] = [];
    let curLine = rawLine.slice(indentMatch ? indentMatch[1]!.length : 0);
    while (true) {
      if (curLine.endsWith('\\') && i + 1 < lines.length && lines[i + 1]!.trim().length > 0) {
        paraLines.push(curLine.slice(0, -1));
        i++;
        curLine = lines[i]!;
      } else if (/ {2}$/.test(curLine) && i + 1 < lines.length && lines[i + 1]!.trim().length > 0) {
        paraLines.push(curLine.slice(0, -2));
        i++;
        curLine = lines[i]!;
      } else {
        paraLines.push(curLine);
        break;
      }
    }
    const runs = parseInlineMarkdown(paraLines.join('\n'));
    const d = makeDepth(detailsDepth, lineIndent);
    pushBlock({
      type: 'paragraph',
      attrs: {},
      runs,
      text: runs.map((r) => r.text).join(''),
      ...(d !== undefined ? { depth: d } : {}),
    });
  }

  if (inFence) {
    const text = fenceLines.join('\n');
    const d = makeDepth(fenceDepth, 0);
    blocks.push({
      type: 'code',
      attrs: fenceLang ? { language: fenceLang } : {},
      runs: text.length > 0 ? [{ text }] : [],
      text,
      ...(d !== undefined ? { depth: d } : {}),
    });
  }

  if (inMath) {
    const text = mathLines.join('\n');
    const d = makeDepth(mathDepth, 0);
    blocks.push({
      type: 'math',
      attrs: { display: 'block' },
      runs: text.length > 0 ? [{ text }] : [],
      text,
      ...(d !== undefined ? { depth: d } : {}),
    });
  }

  return blocks;
}

function serializeRunsToGfm(runs: InlineRun[], preserveHardBreaks = true): string {
  return runs
    .map((run) => {
      let s = preserveHardBreaks ? run.text.replace(/\n/g, '\\\n') : run.text;
      const m = run.marks;
      if (!m) return s;
      if (m.code) s = `\`${s}\``;
      if (m.subscript) s = `<sub>${s}</sub>`;
      if (m.superscript) s = `<sup>${s}</sup>`;
      if (m.underline) s = `<u>${s}</u>`;
      if (m.strike) s = `~~${s}~~`;
      if (m.highlight) s = `==${s}==`;
      if (m.bold) s = `**${s}**`;
      if (m.italic) s = `*${s}*`;
      if (m.link) s = `[${s}](${m.link})`;
      return s;
    })
    .join('');
}

function computeDepths(blocks: BlockNode[]): Map<BlockId, number> {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  const map = new Map<BlockId, number>();
  const resolve = (b: BlockNode): number => {
    if (typeof b.depth === 'number') return b.depth;
    const cached = map.get(b.id);
    if (cached !== undefined) return cached;
    if (!b.parentId) return 0;
    const parent = byId.get(b.parentId);
    if (!parent) return 0;
    const d = resolve(parent) + 1;
    map.set(b.id, d);
    return d;
  };
  for (const b of blocks) map.set(b.id, resolve(b));
  return map;
}

/**
 * Serializes blocks to clean, Git-diffable GFM Markdown (no [b:shortId] anchors).
 */
export function serializeBlocksToMarkdown(blocks: BlockNode[]): string {
  const depths = computeDepths(blocks);
  const out: string[] = [];
  const orderedCounters = new Map<string, number>();
  const detailsStack: number[] = [];

  for (const b of blocks) {
    const rawDepth = depths.get(b.id) ?? 0;

    // Close any open <details> whose descendants have ended.
    while (detailsStack.length > 0 && rawDepth <= detailsStack[detailsStack.length - 1]!) {
      detailsStack.pop();
      out.push('</details>');
    }

    const effectiveDepth = Math.max(0, rawDepth - detailsStack.length);
    const indent = effectiveDepth > 0 ? '  '.repeat(effectiveDepth) : '';
    const parentKey = `${b.parentId ?? 'root'}:${rawDepth}`;

    let orderedNum = 0;
    if (b.type === 'ordered') {
      const prev = orderedCounters.get(parentKey);
      orderedNum = prev === undefined ? (b.attrs.start ?? 1) : prev + 1;
      orderedCounters.set(parentKey, orderedNum);
    } else {
      orderedCounters.delete(parentKey);
    }

    const body = b.runs.length > 0 ? serializeRunsToGfm(b.runs) : b.text.replace(/\n/g, '\\\n');
    switch (b.type) {
      case 'heading':
        out.push(`${indent}${'#'.repeat(Math.min(6, Math.max(1, b.attrs.level ?? 1)))} ${body}`);
        break;
      case 'bullet':
        out.push(`${indent}- ${body}`);
        break;
      case 'ordered':
        out.push(`${indent}${orderedNum}. ${body}`);
        break;
      case 'task':
        out.push(`${indent}${b.attrs.checked ? '- [x]' : '- [ ]'} ${body}`);
        break;
      case 'quote': {
        const qLines = (b.runs.length > 0 ? serializeRunsToGfm(b.runs, false) : b.text)
          .split('\n')
          .map((l) => `${indent}> ${l}`);
        out.push(qLines.join('\n'));
        break;
      }
      case 'code': {
        const lang = b.attrs.language ?? '';
        out.push(`${indent}\`\`\`${lang}\n${b.text}\n\`\`\``);
        break;
      }
      case 'divider':
        out.push(`${indent}---`);
        break;
      case 'image': {
        const alt = String(b.attrs.alt ?? b.text ?? '');
        const src = String(b.attrs.src ?? '');
        const title = b.attrs.title ? ` "${String(b.attrs.title)}"` : '';
        out.push(`${indent}![${alt}](${src}${title})`);
        break;
      }
      case 'table': {
        const table = normalizeTableData(b.attrs.table);
        const gfm = serializeTableToGfm(table)
          .split('\n')
          .map((l) => `${indent}${l}`)
          .join('\n');
        out.push(gfm);
        break;
      }
      case 'details': {
        const openAttr = b.attrs.open !== false ? ' open' : '';
        out.push(`<details${openAttr}>\n<summary>${b.runs.length > 0 ? serializeRunsToGfm(b.runs, false) : b.text}</summary>`);
        detailsStack.push(rawDepth);
        break;
      }
      case 'callout': {
        const tone = String(b.attrs.tone ?? 'info').toUpperCase();
        const cLines = (b.runs.length > 0 ? serializeRunsToGfm(b.runs, false) : b.text).split('\n');
        out.push(
          [`${indent}> [!${tone}] ${cLines[0] ?? ''}`, ...cLines.slice(1).map((l) => `${indent}> ${l}`)].join('\n'),
        );
        break;
      }
      case 'math':
        out.push(`${indent}$$\n${b.text}\n$$`);
        break;
      case 'embed': {
        const kind = b.attrs.kind ?? 'bookmark';
        const title = String(b.attrs.title ?? '');
        const src = String(b.attrs.src ?? '');
        out.push(`${indent}::${kind}[${title}](${src})`);
        break;
      }
      case 'paragraph':
      default:
        out.push(`${indent}${body}`);
        break;
    }
  }

  while (detailsStack.length > 0) {
    detailsStack.pop();
    out.push('</details>');
  }

  return out.join('\n\n');
}
