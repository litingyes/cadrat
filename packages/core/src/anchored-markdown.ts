import type {
  AgentBlockPatch,
  BlockAttrs,
  BlockId,
  BlockNode,
  BlockType,
  CadratStore,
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
      if (m.bold) s = `**${s}**`;
      if (m.italic) s = `*${s}*`;
      if (m.link) s = `[${s}](${m.link})`;
      if (m.entity) s = `@[${s}](${m.entity})`;
      return s;
    })
    .join('');
}

function formatBlockPrefix(type: BlockType, attrs: BlockAttrs): string {
  switch (type) {
    case 'heading':
      return `${'#'.repeat(attrs.level ?? 1)} `;
    case 'bullet':
      return '- ';
    case 'ordered':
      return '1. ';
    case 'task':
      return attrs.checked ? '- [x] ' : '- [ ] ';
    case 'quote':
      return '> ';
    case 'code':
      return attrs.language ? `\`\`\`${attrs.language} ` : '``` ';
    case 'paragraph':
    default:
      return '';
  }
}

export function serializeAnchoredMarkdown(blocks: BlockNode[]): string {
  return blocks
    .map((block) => {
      const prefix = formatBlockPrefix(block.type, block.attrs);
      const inline = block.runs.length > 0 ? serializeRuns(block.runs) : block.text;
      return `[b:${block.shortId}] ${prefix}${inline}`;
    })
    .join('\n');
}

export interface ParsedAnchoredBlock {
  shortId: string;
  type: BlockType;
  attrs: BlockAttrs;
  text: string;
}

export function parseAnchoredMarkdown(markdown: string): ParsedAnchoredBlock[] {
  const out: ParsedAnchoredBlock[] = [];
  const lines = markdown.split(/\r?\n/);

  for (const line of lines) {
    const match = /^\[b:([a-z0-9]+)\]\s?(.*)$/i.exec(line);
    if (!match) continue;
    const shortId = match[1]!;
    const body = match[2] ?? '';

    const heading = /^(#{1,3})\s+(.*)$/.exec(body);
    if (heading) {
      out.push({
        shortId,
        type: 'heading',
        attrs: { level: heading[1]!.length as HeadingLevel },
        text: heading[2]!,
      });
      continue;
    }

    const task = /^-\s\[([ xX])\]\s?(.*)$/.exec(body);
    if (task) {
      out.push({
        shortId,
        type: 'task',
        attrs: { checked: task[1]!.toLowerCase() === 'x' },
        text: task[2]!,
      });
      continue;
    }

    const bullet = /^[-*]\s+(.*)$/.exec(body);
    if (bullet) {
      out.push({ shortId, type: 'bullet', attrs: {}, text: bullet[1]! });
      continue;
    }

    const ordered = /^\d+\.\s+(.*)$/.exec(body);
    if (ordered) {
      out.push({ shortId, type: 'ordered', attrs: {}, text: ordered[1]! });
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(body);
    if (quote) {
      out.push({ shortId, type: 'quote', attrs: {}, text: quote[1]! });
      continue;
    }

    const code = /^```([A-Za-z0-9_+-]*)\s?(.*)$/.exec(body);
    if (code) {
      out.push({
        shortId,
        type: 'code',
        attrs: code[1] ? { language: code[1] } : {},
        text: code[2]!,
      });
      continue;
    }

    out.push({ shortId, type: 'paragraph', attrs: {}, text: body });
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
