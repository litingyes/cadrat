import type { BlockId, CadratStore, InlineRun } from '@cadrat/core';
import type { ParsedBlock } from './types.js';

function applyRunMarks(
  store: CadratStore,
  blockId: BlockId,
  baseOffset: number,
  runs: InlineRun[],
  origin: string,
): void {
  let cursor = baseOffset;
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
 * Inserts parsed single- or multi-block content (with inline marks and nested depth hierarchy)
 * into a CadratStore as a single atomic UndoManager transaction.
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
    // If pasting into an empty paragraph, adopt the pasted block type (e.g. heading, list, quote, table, divider).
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

  const baseDepth = first.depth ?? 0;
  const parentStack: { depth: number; id: BlockId; nextIndex: number }[] = [
    { depth: baseDepth - 1, id: target.parentId ?? '', nextIndex: target.index + 1 },
    { depth: baseDepth, id: targetBlockId, nextIndex: 0 },
  ];

  let lastBlockId = targetBlockId;
  let lastCaretOffset = s + first.text.length;

  for (let i = 1; i < parsed.length; i++) {
    const blk = parsed[i]!;
    const isLast = i === parsed.length - 1;
    const text = isLast ? blk.text + tail : blk.text;
    const blkDepth = blk.depth ?? 0;

    while (parentStack.length > 1 && parentStack[parentStack.length - 1]!.depth >= blkDepth) {
      parentStack.pop();
    }
    const parentEntry = parentStack[parentStack.length - 1]!;
    const resolvedParentId = parentEntry.id.length > 0 ? parentEntry.id : undefined;

    const newId = store.createBlock(text, {
      type: blk.type,
      attrs: blk.attrs,
      parentId: resolvedParentId,
      index: parentEntry.nextIndex++,
      commit: false,
      origin,
    });
    applyRunMarks(store, newId, 0, blk.runs, origin);
    parentStack.push({ depth: blkDepth, id: newId, nextIndex: 0 });

    if (isLast) {
      lastBlockId = newId;
      lastCaretOffset = blk.text.length;
    }
  }

  store.commit(origin);
  return { caretBlockId: lastBlockId, caretOffset: lastCaretOffset };
}
