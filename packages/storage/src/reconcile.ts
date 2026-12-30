import type { BlockAttrs, BlockId, BlockNode, CadratStore, InlineRun } from '@cadrat/core';
import { parseMarkdownToBlocks, type ParsedBlock } from '@cadrat/io-markdown';

export interface ReconcileReport {
  unchanged: number;
  updated: number;
  inserted: number;
  deleted: number;
  preservedBlockIds: BlockId[];
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

function sameBlockContent(a: BlockNode, b: ParsedBlock): boolean {
  return (
    a.type === b.type &&
    a.text === b.text &&
    (a.depth ?? 0) === (b.depth ?? 0) &&
    stableStringify(a.attrs as BlockAttrs) === stableStringify(b.attrs)
  );
}

function applyRuns(store: CadratStore, blockId: BlockId, runs: InlineRun[], origin: string): void {
  let cursor = 0;
  for (const run of runs) {
    const len = run.text.length;
    if (run.marks && len > 0) {
      if (run.marks.bold) store.setMark(blockId, cursor, cursor + len, 'bold', true, false, origin);
      if (run.marks.italic) store.setMark(blockId, cursor, cursor + len, 'italic', true, false, origin);
      if (run.marks.strike) store.setMark(blockId, cursor, cursor + len, 'strike', true, false, origin);
      if (run.marks.underline) store.setMark(blockId, cursor, cursor + len, 'underline', true, false, origin);
      if (run.marks.code) store.setMark(blockId, cursor, cursor + len, 'code', true, false, origin);
      if (run.marks.highlight) {
        store.setMark(blockId, cursor, cursor + len, 'highlight', run.marks.highlight, false, origin);
      }
      if (run.marks.subscript) store.setMark(blockId, cursor, cursor + len, 'subscript', true, false, origin);
      if (run.marks.superscript) store.setMark(blockId, cursor, cursor + len, 'superscript', true, false, origin);
      if (run.marks.color) store.setMark(blockId, cursor, cursor + len, 'color', run.marks.color, false, origin);
      if (run.marks.link) store.setMark(blockId, cursor, cursor + len, 'link', run.marks.link, false, origin);
      if (run.marks.entity) store.setMark(blockId, cursor, cursor + len, 'entity', run.marks.entity, false, origin);
    }
    cursor += len;
  }
}

/**
 * Surgically reconciles externally edited Markdown into a live CadratStore.
 * Matching prefix/suffix blocks are left completely untouched (preserving BlockId,
 * CRDT history, anchors, and marks), middle aligned blocks are updated in place,
 * and the entire reconciliation commits as 1 atomic Undo transaction.
 */
export function reconcileExternalMarkdown(
  store: CadratStore,
  externalMarkdown: string,
  origin = 'reconcile-md',
): ReconcileReport {
  const existing = store.getBlocks();
  const parsed = parseMarkdownToBlocks(externalMarkdown);

  let prefix = 0;
  const minLen = Math.min(existing.length, parsed.length);
  while (prefix < minLen && sameBlockContent(existing[prefix]!, parsed[prefix]!)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    sameBlockContent(
      existing[existing.length - 1 - suffix]!,
      parsed[parsed.length - 1 - suffix]!,
    )
  ) {
    suffix++;
  }

  const preservedBlockIds: BlockId[] = [];
  for (let i = 0; i < prefix; i++) {
    preservedBlockIds.push(existing[i]!.id);
  }
  for (let i = existing.length - suffix; i < existing.length; i++) {
    preservedBlockIds.push(existing[i]!.id);
  }

  const existingMid = existing.slice(prefix, existing.length - suffix);
  const parsedMid = parsed.slice(prefix, parsed.length - suffix);
  const shared = Math.min(existingMid.length, parsedMid.length);

  let updated = 0;
  let inserted = 0;
  let deleted = 0;

  for (let i = 0; i < shared; i++) {
    const oldBlock = existingMid[i]!;
    const nextBlock = parsedMid[i]!;
    if (!sameBlockContent(oldBlock, nextBlock)) {
      if (oldBlock.type !== nextBlock.type || stableStringify(oldBlock.attrs) !== stableStringify(nextBlock.attrs)) {
        store.setBlockType(oldBlock.id, nextBlock.type, nextBlock.attrs, false, origin);
      }
      if (oldBlock.text !== nextBlock.text) {
        store.replaceRange(oldBlock.id, 0, oldBlock.length, nextBlock.text, false, origin);
        applyRuns(store, oldBlock.id, nextBlock.runs, origin);
      }
      updated++;
    }
    preservedBlockIds.push(oldBlock.id);
  }

  if (parsedMid.length > existingMid.length) {
    const depthStack: { depth: number; id: BlockId }[] = [];
    for (let i = 0; i < prefix; i++) {
      const b = existing[i]!;
      const d = b.depth ?? 0;
      while (depthStack.length > 0 && depthStack[depthStack.length - 1]!.depth >= d) {
        depthStack.pop();
      }
      depthStack.push({ depth: d, id: b.id });
    }
    for (let i = 0; i < shared; i++) {
      const b = existingMid[i]!;
      const d = parsedMid[i]!.depth ?? 0;
      while (depthStack.length > 0 && depthStack[depthStack.length - 1]!.depth >= d) {
        depthStack.pop();
      }
      depthStack.push({ depth: d, id: b.id });
    }

    for (let i = shared; i < parsedMid.length; i++) {
      const nextBlock = parsedMid[i]!;
      const d = nextBlock.depth ?? 0;
      while (depthStack.length > 0 && depthStack[depthStack.length - 1]!.depth >= d) {
        depthStack.pop();
      }
      const parentId = d > 0 ? depthStack[depthStack.length - 1]?.id : undefined;
      const newId = store.createBlock(nextBlock.text, {
        type: nextBlock.type,
        attrs: nextBlock.attrs,
        parentId,
        index: parentId ? undefined : prefix + i,
        commit: false,
        origin,
      });
      applyRuns(store, newId, nextBlock.runs, origin);
      depthStack.push({ depth: d, id: newId });
      inserted++;
    }
  } else if (existingMid.length > parsedMid.length) {
    for (let i = existingMid.length - 1; i >= shared; i--) {
      store.deleteBlock(existingMid[i]!.id, false, origin);
      deleted++;
    }
  }

  if (updated > 0 || inserted > 0 || deleted > 0) {
    store.commit(origin);
  }

  return {
    unchanged: prefix + suffix,
    updated,
    inserted,
    deleted,
    preservedBlockIds,
  };
}
