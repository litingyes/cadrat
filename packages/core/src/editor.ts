import { serializeAnchoredMarkdown } from './anchored-markdown.js';
import { nextGraphemeBoundary, prevGraphemeBoundary } from './grapheme.js';
import { hasMarkInRange } from './inline-runs.js';
import { detectBlockShortcut } from './markdown-shortcuts.js';
import { CadratSchemaRegistry, type CadratPlugin } from './plugins.js';
import type {
  BlockAttrs,
  BlockId,
  BlockNode,
  BlockType,
  CadratStore,
  Diagnostic,
  InlineMarkType,
  SearchMatch,
  StoreChangeEvent,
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
}

export class CadratEditor {
  readonly schema: CadratSchemaRegistry;
  private searchQuery = '';
  private diagnostics: Diagnostic[] = [];
  private readonly listeners = new Set<(event: EditorChangeEvent) => void>();
  private readonly unsubscribeStore: () => void;

  constructor(readonly store: CadratStore, options: CadratEditorOptions = {}) {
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
      }
    }

    this.store.commit('typing');
    return { blockId, offset: caretOffset };
  }

  deleteBackward(blockId: BlockId, start: number, end = start): CaretTarget {
    const blocks = this.store.getBlocks();
    const idx = blocks.findIndex((b) => b.id === blockId);
    if (idx === -1) throw new Error(`Block not found: ${blockId}`);
    const block = blocks[idx]!;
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

    // At start of non-paragraph block: demote to paragraph first.
    if (block.type !== 'paragraph') {
      this.store.setBlockType(blockId, 'paragraph', {}, true, 'demote-block');
      return { blockId, offset: 0 };
    }

    // At start of paragraph block: merge into previous block atomically.
    if (idx > 0) {
      const prevBlock = blocks[idx - 1]!;
      const mergeOffset = prevBlock.length;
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

    // At end of block: merge next block into current block atomically.
    if (idx < blocks.length - 1) {
      const nextBlock = blocks[idx + 1]!;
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
    const s = Math.max(0, Math.min(block.length, Math.min(start, end)));
    const e = Math.max(s, Math.min(block.length, Math.max(start, end)));

    // Empty list or quote item exits back to a paragraph.
    if (
      block.length === 0 &&
      (block.type === 'bullet' || block.type === 'ordered' || block.type === 'task' || block.type === 'quote')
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

    const nextType: BlockType =
      block.type === 'bullet' || block.type === 'ordered' || block.type === 'task'
        ? block.type
        : 'paragraph';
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

  toggleMark(blockId: BlockId, start: number, end: number, mark: 'bold' | 'italic' | 'code'): boolean {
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
    this.store.setMark(blockId, s, e, mark, true, true, `mark-${mark}`);
    return true;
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

  toggleTaskChecked(blockId: BlockId): boolean {
    const block = this.store.getBlock(blockId);
    if (!block || block.type !== 'task') return false;
    const next = !block.attrs.checked;
    this.store.updateBlockAttrs(blockId, { checked: next }, true, 'toggle-task');
    return next;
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
