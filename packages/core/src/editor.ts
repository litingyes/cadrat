import { serializeAnchoredMarkdown } from './anchored-markdown.js';
import { nextGraphemeBoundary, prevGraphemeBoundary } from './grapheme.js';
import { hasMarkInRange } from './inline-runs.js';
import { detectBlockShortcut, detectInlineShortcut } from './markdown-shortcuts.js';
import { CadratSchemaRegistry, type CadratPlugin } from './plugins.js';
import { sanitizeCssColor, sanitizeEmbedUrl, sanitizeMediaUrl } from './sanitize.js';
import {
  createDefaultTableData,
  insertTableColumn,
  insertTableRow,
  normalizeTableData,
  removeTableColumn,
  removeTableRow,
  setTableCellValue,
  setTableColumnAlignment,
  tableDataToPlainText,
  toggleTableHeader,
} from './table-utils.js';
import type {
  BlockAttrs,
  BlockId,
  BlockNode,
  BlockType,
  CadratStore,
  CalloutTone,
  Diagnostic,
  EmbedKind,
  HeadingLevel,
  InlineMarkType,
  SearchMatch,
  StoreChangeEvent,
  TableCellAlign,
  TableData,
  TextAlign,
  ToggleableInlineMark,
} from './types.js';

export interface CaretTarget {
  blockId: BlockId;
  offset: number;
}

export interface EditorChangeEvent {
  reason: 'store' | 'search' | 'diagnostics';
  storeEvent?: StoreChangeEvent;
}

export interface CadratEditorOptions {
  plugins?: CadratPlugin[];
  enableInlineShortcuts?: boolean;
}

const NESTABLE_PARENT_TYPES = new Set<string>([
  'bullet',
  'ordered',
  'task',
  'quote',
  'details',
  'callout',
]);

const LIST_TYPES = new Set<string>(['bullet', 'ordered', 'task']);
const VOID_OR_STRUCTURED_SPLIT = new Set<string>(['divider', 'table', 'embed', 'image']);
const NO_INLINE_SHORTCUT_TYPES = new Set<string>(['code', 'math', 'divider', 'table']);

const CLEARABLE_MARKS: InlineMarkType[] = [
  'bold',
  'italic',
  'strike',
  'underline',
  'code',
  'highlight',
  'subscript',
  'superscript',
  'color',
  'link',
  'entity',
];

export class CadratEditor {
  readonly schema: CadratSchemaRegistry;
  private readonly enableInlineShortcuts: boolean;
  private searchQuery = '';
  private diagnostics: Diagnostic[] = [];
  private readonly listeners = new Set<(event: EditorChangeEvent) => void>();
  private readonly unsubscribeStore: () => void;

  constructor(readonly store: CadratStore, options: CadratEditorOptions = {}) {
    this.enableInlineShortcuts = options.enableInlineShortcuts ?? true;
    this.schema = new CadratSchemaRegistry();
    for (const plugin of options.plugins ?? []) {
      this.schema.registerPlugin(plugin);
    }
    this.unsubscribeStore = store.subscribe((storeEvent) => {
      this.emit({ reason: 'store', storeEvent });
    });
  }

  runCommand(name: string, ...args: unknown[]): unknown {
    return this.schema.runCommand(name, this, ...args);
  }

  destroy(): void {
    this.unsubscribeStore();
    this.listeners.clear();
  }

  subscribe(listener: (event: EditorChangeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: EditorChangeEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  getBlocks(): BlockNode[] {
    return this.store.getBlocks();
  }

  getBlock(blockId: BlockId): BlockNode | null {
    return this.store.getBlock(blockId);
  }

  private liftChildrenBeforeDelete(block: BlockNode, origin: string): void {
    const blocks = this.store.getBlocks();
    const children = blocks.filter((b) => b.parentId === block.id);
    if (children.length === 0) return;
    let insertIdx = block.index + 1;
    for (const child of children) {
      this.store.moveBlock(child.id, insertIdx++, block.parentId, false, origin);
    }
  }

  insertText(blockId: BlockId, start: number, end: number, text: string): CaretTarget {
    const block = this.store.getBlock(blockId);
    if (!block) throw new Error(`Block not found: ${blockId}`);
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));

    if (s === e) {
      this.store.insertText(blockId, s, text, false, 'typing');
    } else {
      this.store.replaceRange(blockId, s, e, text, false, 'typing');
    }

    let caretOffset = s + text.length;

    // Detect block-level Markdown or plugin shortcuts when inserting a trailing space in a paragraph.
    if (text === ' ' && block.type === 'paragraph') {
      const updatedText = this.store.getText(blockId);
      const beforeCaret = updatedText.slice(0, caretOffset);
      const shortcut = detectBlockShortcut(beforeCaret) ?? this.schema.matchShortcut(beforeCaret);
      if (shortcut) {
        this.store.deleteText(blockId, 0, shortcut.prefixLength, false, 'markdown-shortcut');
        this.store.setBlockType(blockId, shortcut.type, shortcut.attrs, false, 'markdown-shortcut');
        caretOffset = Math.max(0, caretOffset - shortcut.prefixLength);

        if (shortcut.type === 'divider') {
          const rest = this.store.getText(blockId);
          if (rest.length > 0) {
            this.store.deleteText(blockId, 0, rest.length, false, 'markdown-shortcut');
          }
          const blocks = this.store.getBlocks();
          const cur = blocks.find((b) => b.id === blockId) ?? block;
          const nextSibling = blocks.find(
            (b) => b.parentId === cur.parentId && b.index === cur.index + 1,
          );
          if (nextSibling && nextSibling.type !== 'divider' && nextSibling.type !== 'table') {
            this.store.commit('typing');
            return { blockId: nextSibling.id, offset: 0 };
          }
          const nextId = this.store.createBlock('', {
            type: 'paragraph',
            parentId: cur.parentId,
            index: cur.index + 1,
            commit: false,
            origin: 'markdown-shortcut',
          });
          this.store.commit('typing');
          return { blockId: nextId, offset: 0 };
        }

        if (shortcut.type === 'table') {
          const table = normalizeTableData(shortcut.attrs.table);
          const mirror = tableDataToPlainText(table);
          const rest = this.store.getText(blockId);
          this.store.replaceRange(blockId, 0, rest.length, mirror, false, 'markdown-shortcut');
          this.store.updateBlockAttrs(blockId, { table }, false, 'markdown-shortcut');
          this.store.commit('typing');
          return { blockId, offset: 0 };
        }

        this.store.commit('typing');
        return { blockId, offset: caretOffset };
      }
    }

    // Inline Markdown input rules when closing a delimiter (`*`, `~`, `=`, `` ` ``).
    if (
      this.enableInlineShortcuts &&
      text.length === 1 &&
      '*~`='.includes(text) &&
      !NO_INLINE_SHORTCUT_TYPES.has(block.type)
    ) {
      const updatedText = this.store.getText(blockId);
      const beforeCaret = updatedText.slice(0, caretOffset);
      const inlineMatch = detectInlineShortcut(beforeCaret);
      if (inlineMatch) {
        this.store.replaceRange(
          blockId,
          inlineMatch.start,
          caretOffset,
          inlineMatch.content,
          false,
          'markdown-inline-shortcut',
        );
        this.store.setMark(
          blockId,
          inlineMatch.start,
          inlineMatch.start + inlineMatch.content.length,
          inlineMatch.mark,
          true,
          false,
          'markdown-inline-shortcut',
        );
        caretOffset = inlineMatch.start + inlineMatch.content.length;
      }
    }

    this.store.commit('typing');
    return { blockId, offset: caretOffset };
  }

  insertHardBreak(blockId: BlockId, start: number, end = start): CaretTarget {
    const block = this.store.getBlock(blockId);
    if (!block) throw new Error(`Block not found: ${blockId}`);
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    this.store.replaceRange(blockId, s, e, '\n', true, 'hard-break');
    return { blockId, offset: s + 1 };
  }

  insertBlockAfter(
    targetBlockId: BlockId,
    options: { type?: BlockType; attrs?: BlockAttrs; text?: string; asChild?: boolean } = {},
  ): BlockId {
    const target = this.store.getBlock(targetBlockId);
    if (!target) throw new Error(`Block not found: ${targetBlockId}`);
    if (options.asChild) {
      return this.store.createBlock(options.text ?? '', {
        type: options.type ?? 'paragraph',
        attrs: options.attrs,
        parentId: target.id,
        index: 0,
        commit: true,
        origin: 'insert-block',
      });
    }
    return this.store.createBlock(options.text ?? '', {
      type: options.type ?? 'paragraph',
      attrs: options.attrs,
      parentId: target.parentId,
      index: target.index + 1,
      commit: true,
      origin: 'insert-block',
    });
  }

  deleteBackward(blockId: BlockId, start: number, end = start): CaretTarget {
    const blocks = this.store.getBlocks();
    const idx = blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) throw new Error(`Block not found: ${blockId}`);
    const block = blocks[idx]!;

    if (block.type === 'divider') {
      if (idx > 0) {
        const prev = blocks[idx - 1]!;
        this.store.deleteBlock(blockId, true, 'delete-divider');
        return { blockId: prev.id, offset: prev.length };
      }
      if (idx < blocks.length - 1) {
        const next = blocks[idx + 1]!;
        this.store.deleteBlock(blockId, true, 'delete-divider');
        return { blockId: next.id, offset: 0 };
      }
      this.store.setBlockType(blockId, 'paragraph', {}, true, 'delete-divider');
      return { blockId, offset: 0 };
    }

    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));

    if (e > s) {
      this.store.deleteText(blockId, s, e - s, true, 'delete-range');
      return { blockId, offset: s };
    }

    if (s > 0) {
      const prev = prevGraphemeBoundary(block.text, s);
      this.store.deleteText(blockId, prev, s - prev, true, 'backspace');
      return { blockId, offset: prev };
    }

    // Protect structured blocks from destructive text merges.
    if (block.type === 'table' || block.type === 'embed') {
      if (block.text.length === 0 && blocks.length > 1) {
        this.liftChildrenBeforeDelete(block, 'delete-block');
        const fallback = blocks[idx - 1] ?? blocks[idx + 1]!;
        const offset = idx > 0 ? fallback.length : 0;
        this.store.deleteBlock(blockId, false, 'delete-block');
        this.store.commit('delete-block');
        return { blockId: fallback.id, offset };
      }
      return { blockId, offset: 0 };
    }

    // Nested list item at offset 0 outdents one level before demoting.
    if (block.parentId && LIST_TYPES.has(block.type)) {
      this.outdentBlock(blockId);
      return { blockId, offset: 0 };
    }

    // At start of non-paragraph block: demote to paragraph first.
    if (block.type !== 'paragraph') {
      this.store.setBlockType(blockId, 'paragraph', {}, true, 'demote-block');
      return { blockId, offset: 0 };
    }

    // At start of paragraph right after a divider: delete the divider instead of merging text.
    if (idx > 0 && blocks[idx - 1]!.type === 'divider') {
      this.store.deleteBlock(blocks[idx - 1]!.id, true, 'delete-divider');
      return { blockId, offset: 0 };
    }

    // At start of paragraph right after a structured block: do not corrupt table/embed text.
    if (idx > 0 && (blocks[idx - 1]!.type === 'table' || blocks[idx - 1]!.type === 'embed')) {
      return { blockId, offset: 0 };
    }

    // At start of paragraph block: merge into previous block atomically.
    if (idx > 0) {
      const prevBlock = blocks[idx - 1]!;
      const mergeOffset = prevBlock.length;
      this.liftChildrenBeforeDelete(block, 'merge-block');
      if (block.text.length > 0) {
        this.store.insertText(prevBlock.id, mergeOffset, block.text, false, 'merge-block');
      }
      this.store.deleteBlock(blockId, false, 'merge-block');
      this.store.commit('merge-block');
      return { blockId: prevBlock.id, offset: mergeOffset };
    }

    return { blockId, offset: 0 };
  }

  deleteForward(blockId: BlockId, start: number, end = start): CaretTarget {
    const blocks = this.store.getBlocks();
    const idx = blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) throw new Error(`Block not found: ${blockId}`);
    const block = blocks[idx]!;

    if (block.type === 'divider') {
      return this.deleteBackward(blockId, 0, 0);
    }

    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));

    if (e > s) {
      this.store.deleteText(blockId, s, e - s, true, 'delete-range');
      return { blockId, offset: s };
    }

    if (s < block.length) {
      const next = nextGraphemeBoundary(block.text, s);
      this.store.deleteText(blockId, s, next - s, true, 'delete-forward');
      return { blockId, offset: s };
    }

    if (block.type === 'table' || block.type === 'embed') {
      return { blockId, offset: s };
    }

    if (idx < blocks.length - 1) {
      const nextBlock = blocks[idx + 1]!;
      if (nextBlock.type === 'divider') {
        this.store.deleteBlock(nextBlock.id, true, 'delete-divider');
        return { blockId, offset: s };
      }
      if (nextBlock.type === 'table' || nextBlock.type === 'embed') {
        return { blockId, offset: s };
      }
      this.liftChildrenBeforeDelete(nextBlock, 'merge-forward');
      if (nextBlock.text.length > 0) {
        this.store.insertText(blockId, block.length, nextBlock.text, false, 'merge-forward');
      }
      this.store.deleteBlock(nextBlock.id, false, 'merge-forward');
      this.store.commit('merge-forward');
    }

    return { blockId, offset: s };
  }

  splitBlock(blockId: BlockId, start: number, end = start): CaretTarget {
    const block = this.store.getBlock(blockId);
    if (!block) throw new Error(`Block not found: ${blockId}`);

    if (VOID_OR_STRUCTURED_SPLIT.has(block.type)) {
      const newBlockId = this.store.createBlock('', {
        type: 'paragraph',
        parentId: block.parentId,
        index: block.index + 1,
        commit: true,
        origin: 'split-block',
      });
      return { blockId: newBlockId, offset: 0 };
    }

    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));

    if (block.type === 'details' && s === block.length && e === block.length) {
      const isOpen = block.attrs.open !== false;
      const newBlockId = this.store.createBlock('', {
        type: 'paragraph',
        parentId: isOpen ? block.id : block.parentId,
        index: isOpen ? 0 : block.index + 1,
        commit: true,
        origin: 'split-block',
      });
      return { blockId: newBlockId, offset: 0 };
    }

    // Empty nested list item exits one indentation level first.
    if (block.length === 0 && block.parentId && LIST_TYPES.has(block.type)) {
      this.outdentBlock(blockId);
      return { blockId, offset: 0 };
    }

    // Empty list, quote, or callout item exits back to a paragraph.
    if (
      block.length === 0 &&
      (LIST_TYPES.has(block.type) || block.type === 'quote' || block.type === 'callout')
    ) {
      this.store.setBlockType(blockId, 'paragraph', {}, true, 'exit-list');
      return { blockId, offset: 0 };
    }

    if (e > s) {
      this.store.deleteText(blockId, s, e - s, false, 'split-block');
    }

    const updatedText = this.store.getText(blockId);
    const tail = updatedText.slice(s);
    if (tail.length > 0) {
      this.store.deleteText(blockId, s, tail.length, false, 'split-block');
    }

    const nextType: BlockType = LIST_TYPES.has(block.type) ? block.type : 'paragraph';
    const nextAttrs: BlockAttrs = nextType === 'task' ? { checked: false } : {};

    const newBlockId = this.store.createBlock(tail, {
      type: nextType,
      attrs: nextAttrs,
      parentId: block.parentId,
      index: block.index + 1,
      commit: false,
      origin: 'split-block',
    });
    this.store.commit('split-block');
    return { blockId: newBlockId, offset: 0 };
  }

  deleteCrossBlockRange(
    startBlockId: BlockId,
    startOffset: number,
    endBlockId: BlockId,
    endOffset: number,
    replacement = '',
  ): { caret: CaretTarget; deletedText: string } {
    const blocks = this.store.getBlocks();
    let iStart = blocks.findIndex((b) => b.id === startBlockId);
    let iEnd = blocks.findIndex((b) => b.id === endBlockId);
    if (iStart === -1 || iEnd === -1) {
      throw new Error('Cross-block range references missing block');
    }

    let sBlock = startBlockId;
    let sOff = startOffset;
    let eBlock = endBlockId;
    let eOff = endOffset;

    if (iStart > iEnd || (iStart === iEnd && sOff > eOff)) {
      [iStart, iEnd] = [iEnd, iStart];
      [sBlock, eBlock] = [eBlock, sBlock];
      [sOff, eOff] = [eOff, sOff];
    }

    if (iStart === iEnd) {
      const text = this.store.getText(sBlock);
      const s = Math.max(0, Math.min(text.length, sOff));
      const e = Math.max(s, Math.min(text.length, eOff));
      const deletedText = text.slice(s, e);
      this.store.replaceRange(sBlock, s, e, replacement, true, 'replace-range');
      return {
        caret: { blockId: sBlock, offset: s + replacement.length },
        deletedText,
      };
    }

    const first = blocks[iStart]!;
    const last = blocks[iEnd]!;
    const s = Math.max(0, Math.min(first.length, sOff));
    const e = Math.max(0, Math.min(last.length, eOff));

    const parts: string[] = [first.text.slice(s)];
    for (let i = iStart + 1; i < iEnd; i++) {
      parts.push(blocks[i]!.text);
    }
    parts.push(last.text.slice(0, e));
    const deletedText = parts.join('\n');

    const lastTail = last.text.slice(e);
    this.store.replaceRange(sBlock, s, first.length, replacement + lastTail, false, 'cross-block-delete');
    for (let i = iEnd; i > iStart; i--) {
      this.store.deleteBlock(blocks[i]!.id, false, 'cross-block-delete');
    }
    this.store.commit('cross-block-delete');

    return {
      caret: { blockId: sBlock, offset: s + replacement.length },
      deletedText,
    };
  }

  toggleMark(blockId: BlockId, start: number, end: number, mark: ToggleableInlineMark): boolean {
    const block = this.store.getBlock(blockId);
    if (!block) return false;
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    if (e <= s) return false;

    const active = hasMarkInRange(block.runs, s, e, mark);
    if (active) {
      this.store.unsetMark(blockId, s, e, mark, true, `unmark-${mark}`);
      return false;
    }

    // Mutually exclusive subscript <-> superscript in a single atomic commit.
    if (mark === 'subscript') {
      this.store.unsetMark(blockId, s, e, 'superscript', false, 'mark-subscript');
      this.store.setMark(blockId, s, e, 'subscript', true, false, 'mark-subscript');
      this.store.commit('mark-subscript');
      return true;
    }
    if (mark === 'superscript') {
      this.store.unsetMark(blockId, s, e, 'subscript', false, 'mark-superscript');
      this.store.setMark(blockId, s, e, 'superscript', true, false, 'mark-superscript');
      this.store.commit('mark-superscript');
      return true;
    }

    this.store.setMark(blockId, s, e, mark, true, true, `mark-${mark}`);
    return true;
  }

  setHighlight(blockId: BlockId, start: number, end: number, value: boolean | string | null): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    if (e <= s) return;
    if (!value) {
      this.store.unsetMark(blockId, s, e, 'highlight', true, 'unset-highlight');
      return;
    }
    if (value === true) {
      this.store.setMark(blockId, s, e, 'highlight', true, true, 'set-highlight');
      return;
    }
    const safe = sanitizeCssColor(value);
    if (!safe) {
      this.store.unsetMark(blockId, s, e, 'highlight', true, 'unset-highlight');
      return;
    }
    this.store.setMark(blockId, s, e, 'highlight', safe, true, 'set-highlight');
  }

  setTextColor(blockId: BlockId, start: number, end: number, color: string | null): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    if (e <= s) return;
    const safe = color ? sanitizeCssColor(color) : null;
    if (!safe) {
      this.store.unsetMark(blockId, s, e, 'color', true, 'unset-color');
      return;
    }
    this.store.setMark(blockId, s, e, 'color', safe, true, 'set-color');
  }

  clearMarks(blockId: BlockId, start: number, end: number): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    if (e <= s) return;
    for (const mark of CLEARABLE_MARKS) {
      this.store.unsetMark(blockId, s, e, mark, false, 'clear-marks');
    }
    this.store.commit('clear-marks');
  }

  setLink(blockId: BlockId, start: number, end: number, href: string | null): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    if (e <= s) return;
    if (!href) {
      this.store.unsetMark(blockId, s, e, 'link', true, 'unset-link');
    } else {
      this.store.setMark(blockId, s, e, 'link', href, true, 'set-link');
    }
  }

  setEntity(blockId: BlockId, start: number, end: number, entityId: string | null): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));
    if (e <= s) return;
    if (!entityId) {
      this.store.unsetMark(blockId, s, e, 'entity', true, 'unset-entity');
    } else {
      this.store.setMark(blockId, s, e, 'entity', entityId, true, 'set-entity');
    }
  }

  hasMark(blockId: BlockId, start: number, end: number, mark: InlineMarkType): boolean {
    const block = this.store.getBlock(blockId);
    if (!block) return false;
    return hasMarkInRange(block.runs, Math.min(start, end), Math.max(start, end), mark);
  }

  setBlockType(blockId: BlockId, type: BlockType, attrs?: BlockAttrs): void {
    this.store.setBlockType(blockId, type, attrs, true, 'set-block-type');
  }

  setHeading(blockId: BlockId, level: HeadingLevel): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    const nextAttrs: BlockAttrs = { ...block.attrs, level };
    this.store.setBlockType(blockId, 'heading', nextAttrs, true, 'set-heading');
  }

  setBlockAlign(blockId: BlockId, align: TextAlign | null): void {
    const block = this.store.getBlock(blockId);
    if (!block) return;
    if (align === null) {
      const next: BlockAttrs = { ...block.attrs };
      delete next.align;
      this.store.setBlockType(blockId, block.type, next, true, 'set-align');
      return;
    }
    this.store.updateBlockAttrs(blockId, { align }, true, 'set-align');
  }

  toggleTaskChecked(blockId: BlockId): boolean {
    const block = this.store.getBlock(blockId);
    if (!block || block.type !== 'task') return false;
    const next = !block.attrs.checked;
    this.store.updateBlockAttrs(blockId, { checked: next }, true, 'toggle-task');
    return next;
  }

  toggleDetailsOpen(blockId: BlockId): boolean {
    const block = this.store.getBlock(blockId);
    if (!block || block.type !== 'details') return false;
    const next = block.attrs.open === false;
    this.store.updateBlockAttrs(blockId, { open: next }, true, 'toggle-details');
    return next;
  }

  setCalloutTone(blockId: BlockId, tone: CalloutTone): void {
    const block = this.store.getBlock(blockId);
    if (!block || block.type !== 'callout') return;
    this.store.updateBlockAttrs(blockId, { tone }, true, 'set-callout-tone');
  }

  setCodeLanguage(blockId: BlockId, language: string): void {
    const block = this.store.getBlock(blockId);
    if (!block || block.type !== 'code') return;
    this.store.updateBlockAttrs(blockId, { language: language.trim() }, true, 'set-code-language');
  }

  indentBlock(blockId: BlockId): boolean {
    const blocks = this.store.getBlocks();
    const block = blocks.find((b) => b.id === blockId);
    if (!block) return false;

    const siblings = blocks.filter((b) => b.parentId === block.parentId);
    const sIdx = siblings.findIndex((b) => b.id === blockId);
    if (sIdx <= 0) return false;

    const prevSibling = siblings[sIdx - 1]!;
    if (!NESTABLE_PARENT_TYPES.has(prevSibling.type)) return false;

    const childCount = blocks.filter((b) => b.parentId === prevSibling.id).length;
    this.store.moveBlock(blockId, childCount, prevSibling.id, true, 'indent-block');
    return true;
  }

  outdentBlock(blockId: BlockId): boolean {
    const blocks = this.store.getBlocks();
    const block = blocks.find((b) => b.id === blockId);
    if (!block || !block.parentId) return false;

    const parent = blocks.find((b) => b.id === block.parentId);
    if (!parent) return false;

    const followingSiblings = blocks.filter(
      (b) => b.parentId === parent.id && b.index > block.index,
    );
    this.store.moveBlock(blockId, parent.index + 1, parent.parentId, false, 'outdent-block');
    if (followingSiblings.length > 0 && NESTABLE_PARENT_TYPES.has(block.type)) {
      const existingChildren = blocks.filter((b) => b.parentId === block.id).length;
      for (let i = 0; i < followingSiblings.length; i++) {
        this.store.moveBlock(
          followingSiblings[i]!.id,
          existingChildren + i,
          block.id,
          false,
          'outdent-block',
        );
      }
    }
    this.store.commit('outdent-block');
    return true;
  }

  private resolveInsertTarget(afterBlockId?: BlockId): { parentId?: BlockId; index: number } {
    if (!afterBlockId) {
      const roots = this.store.getBlocks().filter((b) => !b.parentId);
      return { parentId: undefined, index: roots.length };
    }
    const target = this.store.getBlock(afterBlockId);
    if (!target) {
      const roots = this.store.getBlocks().filter((b) => !b.parentId);
      return { parentId: undefined, index: roots.length };
    }
    return { parentId: target.parentId, index: target.index + 1 };
  }

  insertDivider(afterBlockId?: BlockId): { dividerId: BlockId; nextBlockId: BlockId } {
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    const dividerId = this.store.createBlock('', {
      type: 'divider',
      parentId,
      index,
      commit: false,
      origin: 'insert-divider',
    });
    const nextBlockId = this.store.createBlock('', {
      type: 'paragraph',
      parentId,
      index: index + 1,
      commit: false,
      origin: 'insert-divider',
    });
    this.store.commit('insert-divider');
    return { dividerId, nextBlockId };
  }

  insertImage(
    afterBlockId: BlockId | undefined,
    attrs: {
      src: string;
      alt?: string;
      title?: string;
      width?: number | string;
      align?: TextAlign;
      caption?: string;
    },
  ): BlockId {
    const safeSrc = sanitizeMediaUrl(attrs.src) ?? '';
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    const blockAttrs: BlockAttrs = {
      src: safeSrc,
      alt: attrs.alt ?? '',
    };
    if (attrs.title) blockAttrs.title = attrs.title;
    if (attrs.width !== undefined) blockAttrs.width = attrs.width;
    if (attrs.align) blockAttrs.align = attrs.align;
    return this.store.createBlock(attrs.caption ?? '', {
      type: 'image',
      attrs: blockAttrs,
      parentId,
      index,
      commit: true,
      origin: 'insert-image',
    });
  }

  insertTable(
    afterBlockId: BlockId | undefined,
    options: { rows?: number; cols?: number; headerRow?: boolean } = {},
  ): BlockId {
    const table = createDefaultTableData(
      options.rows ?? 3,
      options.cols ?? 3,
      options.headerRow ?? true,
    );
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    return this.store.createBlock(tableDataToPlainText(table), {
      type: 'table',
      attrs: { table },
      parentId,
      index,
      commit: true,
      origin: 'insert-table',
    });
  }

  insertDetails(
    afterBlockId: BlockId | undefined,
    summary = 'Details',
    options: { open?: boolean; initialChildText?: string } = {},
  ): { detailsId: BlockId; childId: BlockId } {
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    const detailsId = this.store.createBlock(summary, {
      type: 'details',
      attrs: { open: options.open ?? true },
      parentId,
      index,
      commit: false,
      origin: 'insert-details',
    });
    const childId = this.store.createBlock(options.initialChildText ?? '', {
      type: 'paragraph',
      parentId: detailsId,
      index: 0,
      commit: false,
      origin: 'insert-details',
    });
    this.store.commit('insert-details');
    return { detailsId, childId };
  }

  insertCallout(
    afterBlockId: BlockId | undefined,
    text = '',
    tone: CalloutTone = 'info',
  ): BlockId {
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    return this.store.createBlock(text, {
      type: 'callout',
      attrs: { tone },
      parentId,
      index,
      commit: true,
      origin: 'insert-callout',
    });
  }

  insertMath(afterBlockId: BlockId | undefined, formula = ''): BlockId {
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    return this.store.createBlock(formula, {
      type: 'math',
      attrs: { display: 'block' },
      parentId,
      index,
      commit: true,
      origin: 'insert-math',
    });
  }

  insertEmbed(
    afterBlockId: BlockId | undefined,
    attrs: {
      src: string;
      kind?: EmbedKind;
      title?: string;
      poster?: string;
      aspectRatio?: string;
      caption?: string;
    },
  ): BlockId {
    const reqKind = attrs.kind ?? 'bookmark';
    const sanitized = sanitizeEmbedUrl(attrs.src, reqKind);
    const blockAttrs: BlockAttrs = {
      kind: sanitized?.resolvedKind ?? reqKind,
      src: sanitized?.url ?? '',
    };
    if (attrs.title) blockAttrs.title = attrs.title;
    if (attrs.poster) {
      const safePoster = sanitizeMediaUrl(attrs.poster);
      if (safePoster) blockAttrs.poster = safePoster;
    }
    if (attrs.aspectRatio) blockAttrs.aspectRatio = attrs.aspectRatio;
    const { parentId, index } = this.resolveInsertTarget(afterBlockId);
    return this.store.createBlock(attrs.caption ?? '', {
      type: 'embed',
      attrs: blockAttrs,
      parentId,
      index,
      commit: true,
      origin: 'insert-embed',
    });
  }

  private commitTableUpdate(blockId: BlockId, updater: (table: TableData) => TableData, origin: string): boolean {
    const block = this.store.getBlock(blockId);
    if (!block || block.type !== 'table') return false;
    const current = normalizeTableData(block.attrs.table);
    const next = updater(current);
    const mirror = tableDataToPlainText(next);
    this.store.updateBlockAttrs(blockId, { table: next }, false, origin);
    if (mirror !== block.text) {
      this.store.replaceRange(blockId, 0, block.length, mirror, false, origin);
    }
    this.store.commit(origin);
    return true;
  }

  setTableCell(blockId: BlockId, row: number, col: number, text: string): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => setTableCellValue(table, row, col, text),
      'table-cell-edit',
    );
  }

  addTableRow(blockId: BlockId, index?: number): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => insertTableRow(table, index),
      'table-add-row',
    );
  }

  deleteTableRow(blockId: BlockId, index: number): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => removeTableRow(table, index),
      'table-delete-row',
    );
  }

  addTableColumn(blockId: BlockId, index?: number): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => insertTableColumn(table, index),
      'table-add-col',
    );
  }

  deleteTableColumn(blockId: BlockId, index: number): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => removeTableColumn(table, index),
      'table-delete-col',
    );
  }

  toggleTableHeaderRow(blockId: BlockId): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => toggleTableHeader(table),
      'table-toggle-header',
    );
  }

  setTableColumnAlign(blockId: BlockId, col: number, align: TableCellAlign): boolean {
    return this.commitTableUpdate(
      blockId,
      (table) => setTableColumnAlignment(table, col, align),
      'table-col-align',
    );
  }

  moveBlock(blockId: BlockId, index?: number, parentId?: BlockId): void {
    this.store.moveBlock(blockId, index, parentId, true, 'move-block');
  }

  undo(): boolean {
    return this.store.undo();
  }

  redo(): boolean {
    return this.store.redo();
  }

  canUndo(): boolean {
    return this.store.canUndo();
  }

  canRedo(): boolean {
    return this.store.canRedo();
  }

  setSearchQuery(query: string): void {
    this.searchQuery = query;
    this.emit({ reason: 'search' });
  }

  getSearchQuery(): string {
    return this.searchQuery;
  }

  getSearchMatches(): SearchMatch[] {
    const term = this.searchQuery.trim();
    if (term.length === 0) return [];
    const lower = term.toLowerCase();
    const matches: SearchMatch[] = [];
    for (const block of this.store.getBlocks()) {
      const hay = block.text.toLowerCase();
      let pos = hay.indexOf(lower);
      while (pos !== -1) {
        matches.push({ blockId: block.id, start: pos, end: pos + term.length });
        pos = hay.indexOf(lower, pos + term.length);
      }
    }
    return matches;
  }

  setDiagnostics(diagnostics: Diagnostic[]): void {
    this.diagnostics = [...diagnostics];
    this.emit({ reason: 'diagnostics' });
  }

  getDiagnostics(): Diagnostic[] {
    return [...this.diagnostics];
  }

  toAnchoredMarkdown(): string {
    return serializeAnchoredMarkdown(this.store.getBlocks());
  }
}
