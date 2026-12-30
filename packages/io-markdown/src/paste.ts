import type { BlockId, CadratStore, InlineRun } from '@cadrat/core';
import type { ParsedBlock } from './types.js';

function applyRunMarks(store: CadratStore, blockId: BlockId, baseOffset: number, runs: InlineRun[], origin: string): void {
  let cursor = baseOffset;
  for (const run of runs) {
    const len = run.text.length;
    if (run.marks && len > 0) {
      if (run.marks.bold) store.setMark(blockId, cursor, cursor + len, 'bold', true, false, origin);
      if (run.marks.italic) store.setMark(blockId, cursor, cursor + len, 'italic', true, false, origin);
      if (run.marks.code) store.setMark(blockId, cursor, cursor + len, 'code', true, false, origin);
      if (run.marks.link) store.setMark(blockId, cursor, cursor + len, 'link', run.marks.link, false, origin);
      if (run.marks.entity) store.setMark(blockId, cursor, cursor + len, 'entity', run.marks.entity, false, origin);
    }
    cursor += len;
  }
}

/**
 * Inserts parsed single- or multi-block content (with inline marks) into a CadratStore
 * as a single atomic UndoManager transaction.
 */
export function insertParsedBlocks(
  store: CadratStore,
  targetBlockId: BlockId,
  startOffset: number,
  endOffset: number,
  parsed: ParsedBlock[],
  origin = 'paste',
): { caretBlockId: BlockId; caretOffset: number } {
  if (parsed.length === 0) {
    return { caretBlockId: targetBlockId, caretOffset: startOffset };
  }

  const target = store.getBlock(targetBlockId);
  if (!target) throw new Error(`Target block not found: ${targetBlockId}`);

  const s = Math.max(0, Math.min(target.length, Math.min(startOffset, endOffset)));
  const e = Math.max(s, Math.min(target.length, Math.max(startOffset, endOffset)));

  if (parsed.length === 1) {
    const first = parsed[0]!;
    store.replaceRange(targetBlockId, s, e, first.text, false, origin);
    applyRunMarks(store, targetBlockId, s, first.runs, origin);
    // If pasting into an empty paragraph, adopt the pasted block type (e.g. heading, list, quote).
    if (s === 0 && e === target.length && target.type === 'paragraph' && first.type !== 'paragraph') {
      store.setBlockType(targetBlockId, first.type, first.attrs, false, origin);
    }
    store.commit(origin);
    return { caretBlockId: targetBlockId, caretOffset: s + first.text.length };
  }

  const tail = target.text.slice(e);
  const first = parsed[0]!;
  store.replaceRange(targetBlockId, s, target.length, first.text, false, origin);
  applyRunMarks(store, targetBlockId, s, first.runs, origin);
  if (s === 0 && target.type === 'paragraph' && first.type !== 'paragraph') {
    store.setBlockType(targetBlockId, first.type, first.attrs, false, origin);
  }

  let insertIdx = target.index + 1;
  let lastBlockId = targetBlockId;
  let lastCaretOffset = s + first.text.length;

  for (let i = 1; i < parsed.length; i++) {
    const blk = parsed[i]!;
    const isLast = i === parsed.length - 1;
    const text = isLast ? blk.text + tail : blk.text;
    const newId = store.createBlock(text, {
      type: blk.type,
      attrs: blk.attrs,
      parentId: target.parentId,
      index: insertIdx++,
      commit: false,
      origin,
    });
    applyRunMarks(store, newId, 0, blk.runs, origin);
    if (isLast) {
      lastBlockId = newId;
      lastCaretOffset = blk.text.length;
    }
  }

  store.commit(origin);
  return { caretBlockId: lastBlockId, caretOffset: lastCaretOffset };
}
