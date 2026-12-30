import {
  normalizeTableData,
  parseGfmTableLines,
  serializeTableToGfm,
} from './table-utils.js';
import type {
  AgentBlockPatch,
  BlockAttrs,
  BlockId,
  BlockNode,
  BlockType,
  CadratStore,
  CalloutTone,
  EmbedKind,
  HeadingLevel,
  InlineRun,
} from './types.js';

/**
 * Deterministic 6-char base36 short ID derived from a stable BlockId (FNV-1a 32-bit).
 */
export function toShortId(blockId: BlockId): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < blockId.length; i++) {
    hash ^= blockId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, '0').slice(0, 6);
}

/**
 * Rough cross-lingual token estimator for relative prompt budget comparisons.
 */
export function estimateTokens(text: string): number {
  const cjk = text.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g)?.length ?? 0;
  const withoutCjk = text.replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g, ' ');
  const tokens = withoutCjk.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g)?.length ?? 0;
  return Math.max(1, cjk + tokens);
}

function serializeRuns(runs: InlineRun[]): string {
  if (runs.length === 0) return '';
  return runs
    .map((run) => {
      let s = run.text;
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
      if (m.entity) s = `@[${s}](${m.entity})`;
      return s;
    })
    .join('');
}

function computeDepthMap(blocks: BlockNode[]): Map<BlockId, number> {
  const byId = new Map<BlockId, BlockNode>();
  for (const b of blocks) {
    byId.set(b.id, b);
  }
  const depths = new Map<BlockId, number>();
  const resolve = (b: BlockNode): number => {
    if (typeof b.depth === 'number') return b.depth;
    const cached = depths.get(b.id);
    if (cached !== undefined) return cached;
    if (!b.parentId) {
      depths.set(b.id, 0);
      return 0;
    }
    const parent = byId.get(b.parentId);
    if (!parent) {
      depths.set(b.id, 0);
      return 0;
    }
    const d = resolve(parent) + 1;
    depths.set(b.id, d);
    return d;
  };
  for (const b of blocks) {
    depths.set(b.id, resolve(b));
  }
  return depths;
}

function formatBlockPrefix(type: BlockType, attrs: BlockAttrs): string {
  switch (type) {
    case 'heading':
      return `${'#'.repeat(Math.min(6, Math.max(1, attrs.level ?? 1)))} `;
    case 'bullet':
      return '- ';
    case 'ordered':
      return `${attrs.start ?? 1}. `;
    case 'task':
      return attrs.checked ? '- [x] ' : '- [ ] ';
    case 'quote':
      return '> ';
    case 'code':
      return attrs.language ? `\`\`\`${attrs.language} ` : '``` ';
    case 'divider':
      return '---';
    case 'details':
      return `>>>[${attrs.open !== false ? 'open' : 'closed'}] `;
    case 'callout':
      return `> [!${String(attrs.tone ?? 'info').toUpperCase()}] `;
    case 'paragraph':
    default:
      return '';
  }
}

export function serializeAnchoredMarkdown(blocks: BlockNode[]): string {
  const depths = computeDepthMap(blocks);
  return blocks
    .map((block) => {
      const depth = depths.get(block.id) ?? 0;
      const indent = depth > 0 ? '  '.repeat(depth) : '';
      const inline = block.runs.length > 0 ? serializeRuns(block.runs) : block.text;

      if (block.type === 'divider') {
        return `[b:${block.shortId}] ${indent}---`;
      }
      if (block.type === 'image') {
        const alt = String(block.attrs.alt ?? '');
        const src = String(block.attrs.src ?? '');
        const captionSuffix = block.text && block.text !== alt ? ` | ${block.text}` : '';
        return `[b:${block.shortId}] ${indent}![${alt}](${src})${captionSuffix}`;
      }
      if (block.type === 'table') {
        const gfm = serializeTableToGfm(normalizeTableData(block.attrs.table));
        const rows = gfm.split('\n');
        return `[b:${block.shortId}] ${indent}${rows[0]}\n${rows
          .slice(1)
          .map((r) => `${indent}${r}`)
          .join('\n')}`;
      }
      if (block.type === 'math') {
        return `[b:${block.shortId}] ${indent}$$ ${block.text.replace(/\n/g, '\\n')} $$`;
      }
      if (block.type === 'embed') {
        const kind = block.attrs.kind ?? 'bookmark';
        const title = String(block.attrs.title ?? '');
        const src = String(block.attrs.src ?? '');
        const extra = inline ? ` ${inline}` : '';
        return `[b:${block.shortId}] ${indent}::${kind}[${title}](${src})${extra}`;
      }
      if (block.type === 'code') {
        const prefix = formatBlockPrefix(block.type, block.attrs);
        return `[b:${block.shortId}] ${indent}${prefix}${block.text.replace(/\n/g, '\\n')}`;
      }

      const prefix = formatBlockPrefix(block.type, block.attrs);
      return `[b:${block.shortId}] ${indent}${prefix}${inline}`;
    })
    .join('\n');
}

export interface ParsedAnchoredBlock {
  shortId: string;
  type: BlockType;
  attrs: BlockAttrs;
  text: string;
  depth?: number;
}

const VALID_CALLOUT_TONES = new Set<CalloutTone>(['info', 'warning', 'tip', 'danger', 'note']);
const VALID_EMBED_KINDS = new Set<EmbedKind>(['video', 'audio', 'embed', 'bookmark']);

export function parseAnchoredMarkdown(markdown: string): ParsedAnchoredBlock[] {
  const out: ParsedAnchoredBlock[] = [];
  const lines = markdown.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const match = /^\[b:([a-z0-9]+)\]\s?(.*)$/i.exec(line);
    if (!match) continue;
    const shortId = match[1]!;
    const rawBody = match[2] ?? '';

    const indentMatch = /^((?:  )+)/.exec(rawBody);
    const depth = indentMatch ? Math.floor(indentMatch[1]!.length / 2) : 0;
    const body = indentMatch ? rawBody.slice(indentMatch[1]!.length) : rawBody;
    const withDepth = (item: ParsedAnchoredBlock): ParsedAnchoredBlock =>
      depth > 0 ? { ...item, depth } : item;

    if (body === '---') {
      out.push(withDepth({ shortId, type: 'divider', attrs: {}, text: '' }));
      continue;
    }

    if (body.startsWith('|')) {
      const tableLines: string[] = [body];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1]!;
        if (/^\[b:[a-z0-9]+\]/i.test(nextLine)) break;
        const trimmedNext = nextLine.trim();
        if (!trimmedNext.startsWith('|')) break;
        tableLines.push(trimmedNext);
        i++;
      }
      const parsedTable = parseGfmTableLines(tableLines);
      if (parsedTable) {
        const text = parsedTable.rows.map((r) => r.map((c) => c.text).join('\t')).join('\n');
        out.push(withDepth({ shortId, type: 'table', attrs: { table: parsedTable }, text }));
        continue;
      }
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(body);
    if (heading) {
      out.push(
        withDepth({
          shortId,
          type: 'heading',
          attrs: { level: heading[1]!.length as HeadingLevel },
          text: heading[2]!,
        }),
      );
      continue;
    }

    const details = /^>>>\[(open|closed)\]\s?(.*)$/i.exec(body);
    if (details) {
      out.push(
        withDepth({
          shortId,
          type: 'details',
          attrs: { open: details[1]!.toLowerCase() === 'open' },
          text: details[2] ?? '',
        }),
      );
      continue;
    }

    const callout = /^>\s\[!([A-Z]+)\]\s?(.*)$/i.exec(body);
    if (callout) {
      const rawTone = callout[1]!.toLowerCase();
      const tone: CalloutTone =
        rawTone === 'caution'
          ? 'danger'
          : VALID_CALLOUT_TONES.has(rawTone as CalloutTone)
            ? (rawTone as CalloutTone)
            : 'info';
      out.push(
        withDepth({
          shortId,
          type: 'callout',
          attrs: { tone },
          text: callout[2] ?? '',
        }),
      );
      continue;
    }

    const math = /^\$\$\s?([\s\S]*?)\s?\$\$$/.exec(body);
    if (math) {
      out.push(
        withDepth({
          shortId,
          type: 'math',
          attrs: { display: 'block' },
          text: (math[1] ?? '').replace(/\\n/g, '\n'),
        }),
      );
      continue;
    }

    const image = /^!\[([^\]]*)\]\(([^)]*)\)(?:\s\|\s(.*))?$/.exec(body);
    if (image) {
      const alt = image[1] ?? '';
      const src = image[2] ?? '';
      const caption = image[3] ?? alt;
      out.push(
        withDepth({
          shortId,
          type: 'image',
          attrs: { src, alt },
          text: caption,
        }),
      );
      continue;
    }

    const embed = /^::([a-z]+)\[([^\]]*)\]\(([^)]*)\)(?:\s(.*))?$/i.exec(body);
    if (embed && VALID_EMBED_KINDS.has(embed[1]!.toLowerCase() as EmbedKind)) {
      const kind = embed[1]!.toLowerCase() as EmbedKind;
      const title = embed[2] ?? '';
      const src = embed[3] ?? '';
      out.push(
        withDepth({
          shortId,
          type: 'embed',
          attrs: { kind, src, ...(title ? { title } : {}) },
          text: embed[4] ?? '',
        }),
      );
      continue;
    }

    const task = /^-\s\[([ xX])\]\s?(.*)$/.exec(body);
    if (task) {
      out.push(
        withDepth({
          shortId,
          type: 'task',
          attrs: { checked: task[1]!.toLowerCase() === 'x' },
          text: task[2]!,
        }),
      );
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(body);
    if (bullet) {
      out.push(withDepth({ shortId, type: 'bullet', attrs: {}, text: bullet[1]! }));
      continue;
    }

    const ordered = /^(\d+)\.\s+(.*)$/.exec(body);
    if (ordered) {
      const startNum = Number(ordered[1]);
      out.push(
        withDepth({
          shortId,
          type: 'ordered',
          attrs: startNum === 1 ? {} : { start: startNum },
          text: ordered[2]!,
        }),
      );
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(body);
    if (quote) {
      out.push(withDepth({ shortId, type: 'quote', attrs: {}, text: quote[1]! }));
      continue;
    }

    const code = /^```([A-Za-z0-9_+-]*)\s?(.*)$/.exec(body);
    if (code) {
      out.push(
        withDepth({
          shortId,
          type: 'code',
          attrs: code[1] ? { language: code[1] } : {},
          text: code[2]!.replace(/\\n/g, '\n'),
        }),
      );
      continue;
    }

    out.push(withDepth({ shortId, type: 'paragraph', attrs: {}, text: body }));
  }
  return out;
}

function resolveTargetBlock(store: CadratStore, targetId: string): BlockNode | null {
  const cleaned = targetId.startsWith('b:') ? targetId.slice(2) : targetId;
  const blocks = store.getBlocks();
  return blocks.find((b) => b.id === cleaned || b.shortId === cleaned) ?? null;
}

/**
 * Applies targeted block patches while leaving untouched blocks' IDs, marks, and anchors intact.
 * Commits all patches as a single atomic Undo transaction.
 */
export function applyAnchoredPatch(
  store: CadratStore,
  patches: AgentBlockPatch[],
  origin = 'ai-patch',
): BlockId[] {
  const createdOrModified: BlockId[] = [];

  for (const patch of patches) {
    const target = resolveTargetBlock(store, patch.targetId);
    if (!target) {
      throw new Error(`Anchored patch target not found: ${patch.targetId}`);
    }

    if (patch.op === 'replace_block') {
      if (patch.text !== undefined) {
        const current = store.getText(target.id);
        store.replaceRange(target.id, 0, current.length, patch.text, false, origin);
      }
      if (patch.type !== undefined) {
        store.setBlockType(target.id, patch.type, patch.attrs ?? target.attrs, false, origin);
      } else if (patch.attrs !== undefined) {
        store.updateBlockAttrs(target.id, patch.attrs, false, origin);
      }
      if (patch.provenance !== undefined) {
        store.setBlockProvenance(target.id, patch.provenance, false, origin);
      }
      createdOrModified.push(target.id);
    } else if (patch.op === 'insert_after') {
      const insertedId = store.createBlock(patch.text ?? '', {
        type: patch.type ?? 'paragraph',
        attrs: patch.attrs,
        parentId: target.parentId,
        index: target.index + 1,
        provenance: patch.provenance,
        commit: false,
        origin,
      });
      createdOrModified.push(insertedId);
    } else if (patch.op === 'delete_block') {
      store.deleteBlock(target.id, false, origin);
      createdOrModified.push(target.id);
    }
  }

  if (patches.length > 0) {
    store.commit(origin);
  }
  return createdOrModified;
}
