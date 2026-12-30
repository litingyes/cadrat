import { normalizeRuns, type BlockNode, type HeadingLevel, type InlineRun } from '@cadrat/core';
import { sanitizeHref, type ParsedBlock } from './types.js';

function parseInlineMarkdown(input: string): InlineRun[] {
  const runs: InlineRun[] = [];
  const tokenRe = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^)]+)\)/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > cursor) {
      runs.push({ text: input.slice(cursor, match.index) });
    }
    if (match[1] !== undefined) {
      runs.push({ text: match[1], marks: { code: true } });
    } else if (match[2] !== undefined) {
      runs.push({ text: match[2], marks: { bold: true } });
    } else if (match[3] !== undefined) {
      runs.push({ text: match[3], marks: { italic: true } });
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const safe = sanitizeHref(match[5]);
      runs.push(safe ? { text: match[4], marks: { link: safe } } : { text: match[4] });
    }
    cursor = match.index + match[0].length;
  }

  if (cursor < input.length) {
    runs.push({ text: input.slice(cursor) });
  }
  return normalizeRuns(runs);
}

export function parseMarkdownToBlocks(markdown: string): ParsedBlock[] {
  const lines = markdown.split(/\r?\n/);
  const blocks: ParsedBlock[] = [];
  let inFence = false;
  let fenceLang = '';
  let fenceLines: string[] = [];

  for (const line of lines) {
    if (inFence) {
      if (/^```\s*$/.test(line)) {
        const text = fenceLines.join('\n');
        blocks.push({
          type: 'code',
          attrs: fenceLang ? { language: fenceLang } : {},
          runs: text.length > 0 ? [{ text }] : [],
          text,
        });
        inFence = false;
        fenceLang = '';
        fenceLines = [];
      } else {
        fenceLines.push(line);
      }
      continue;
    }

    const fenceOpen = /^```([A-Za-z0-9_+-]*)\s*$/.exec(line);
    if (fenceOpen) {
      inFence = true;
      fenceLang = fenceOpen[1] ?? '';
      fenceLines = [];
      continue;
    }

    if (line.trim().length === 0) continue;

    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      const runs = parseInlineMarkdown(heading[2]!);
      blocks.push({
        type: 'heading',
        attrs: { level: heading[1]!.length as HeadingLevel },
        runs,
        text: runs.map((r) => r.text).join(''),
      });
      continue;
    }

    const task = /^[-*]\s+\[([ xX])\]\s+(.*)$/.exec(line);
    if (task) {
      const runs = parseInlineMarkdown(task[2]!);
      blocks.push({
        type: 'task',
        attrs: { checked: task[1]!.toLowerCase() === 'x' },
        runs,
        text: runs.map((r) => r.text).join(''),
      });
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (bullet) {
      const runs = parseInlineMarkdown(bullet[1]!);
      blocks.push({
        type: 'bullet',
        attrs: {},
        runs,
        text: runs.map((r) => r.text).join(''),
      });
      continue;
    }

    const ordered = /^\d+\.\s+(.*)$/.exec(line);
    if (ordered) {
      const runs = parseInlineMarkdown(ordered[1]!);
      blocks.push({
        type: 'ordered',
        attrs: {},
        runs,
        text: runs.map((r) => r.text).join(''),
      });
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      const runs = parseInlineMarkdown(quote[1]!);
      blocks.push({
        type: 'quote',
        attrs: {},
        runs,
        text: runs.map((r) => r.text).join(''),
      });
      continue;
    }

    const runs = parseInlineMarkdown(line);
    blocks.push({
      type: 'paragraph',
      attrs: {},
      runs,
      text: runs.map((r) => r.text).join(''),
    });
  }

  if (inFence) {
    const text = fenceLines.join('\n');
    blocks.push({
      type: 'code',
      attrs: fenceLang ? { language: fenceLang } : {},
      runs: text.length > 0 ? [{ text }] : [],
      text,
    });
  }

  return blocks;
}

function serializeRunsToGfm(runs: InlineRun[]): string {
  return runs
    .map((run) => {
      let s = run.text;
      const m = run.marks;
      if (!m) return s;
      if (m.code) s = `\`${s}\``;
      if (m.bold) s = `**${s}**`;
      if (m.italic) s = `*${s}*`;
      if (m.link) s = `[${s}](${m.link})`;
      return s;
    })
    .join('');
}

/**
 * Serializes blocks to clean, Git-diffable GFM Markdown (no [b:shortId] anchors).
 */
export function serializeBlocksToMarkdown(blocks: BlockNode[]): string {
  const out: string[] = [];
  let orderedNum = 0;

  for (const b of blocks) {
    if (b.type === 'ordered') {
      orderedNum++;
    } else {
      orderedNum = 0;
    }

    const body = b.runs.length > 0 ? serializeRunsToGfm(b.runs) : b.text;
    switch (b.type) {
      case 'heading':
        out.push(`${'#'.repeat(b.attrs.level ?? 1)} ${body}`);
        break;
      case 'bullet':
        out.push(`- ${body}`);
        break;
      case 'ordered':
        out.push(`${orderedNum}. ${body}`);
        break;
      case 'task':
        out.push(`${b.attrs.checked ? '- [x]' : '- [ ]'} ${body}`);
        break;
      case 'quote':
        out.push(`> ${body}`);
        break;
      case 'code': {
        const lang = b.attrs.language ?? '';
        out.push(`\`\`\`${lang}\n${b.text}\n\`\`\``);
        break;
      }
      case 'paragraph':
      default:
        out.push(body);
        break;
    }
  }
  return out.join('\n\n');
}
