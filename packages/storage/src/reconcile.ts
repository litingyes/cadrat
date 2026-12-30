import type { BlockId, BlockNode, CadratStore } from '@cadrat/core';
import { parseMarkdownToBlocks, type ParsedBlock } from '@cadrat/io-markdown';

export interface ReconcileReport {
  unchanged: number;
  updated: number;
  inserted: number;
  deleted: number;
  preservedBlockIds: BlockId[];
}

function sameBlockContent(a: BlockNode, b: ParsedBlock): boolean {
  return (
    a.type === b.type &&
    a.text === b.text &&
    (a.attrs.level ?? null) === (b.attrs.level ?? null) &&
    (a.attrs.checked ?? null) === (b.attrs.checked ?? null)
  );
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
      if (oldBlock.type !== nextBlock.type || JSON.stringify(oldBlock.attrs) !== JSON.stringify(nextBlock.attrs)) {
        store.setBlockType(oldBlock.id, nextBlock.type, nextBlock.attrs, false, origin);
      }
      if (oldBlock.text !== nextBlock.text) {
        store.replaceRange(oldBlock.id, 0, oldBlock.length, nextBlock.text, false, origin);
      }
      updated++;
    }
    preservedBlockIds.push(oldBlock.id);
  }

  if (parsedMid.length > existingMid.length) {
    for (let i = shared; i < parsedMid.length; i++) {
      const nextBlock = parsedMid[i]!;
      store.createBlock(nextBlock.text, {
        type: nextBlock.type,
        attrs: nextBlock.attrs,
        index: prefix + i,
        commit: false,
        origin,
      });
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
