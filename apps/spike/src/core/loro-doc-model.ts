import {
  LoroDoc,
  LoroText,
  UndoManager,
  type Cursor,
  type Frontiers,
  type LoroTree,
  type LoroTreeNode,
  type PeerID,
  type Side,
  type TreeID,
} from 'loro-crdt';

export type BlockType = 'heading' | 'paragraph' | 'quote' | 'code';

export interface BlockSnapshot {
  blockId: TreeID;
  shortId: string;
  parentId: TreeID | undefined;
  index: number;
  type: BlockType;
  text: string;
  length: number;
}

export interface LoroDocModelOptions {
  peerId?: PeerID | bigint | number;
  mergeInterval?: number;
}

export interface CursorPosition {
  blockId: TreeID;
  offset: number;
  side: Side;
}

export interface AnchoredMarkdownMetrics {
  markdown: string;
  markdownChars: number;
  htmlChars: number;
  charReductionPct: number;
  markdownEstTokens: number;
  htmlEstTokens: number;
  tokenReductionPct: number;
}

/**
 * Rough cross-lingual token estimator (good for relative Markdown vs HTML comparisons).
 * Counts each CJK code point as ~1 token, whitespace-separated ASCII words as ~1 token,
 * and punctuation/symbol clusters as ~0.5-1 token each.
 */
export function estimateTokens(text: string): number {
  const cjk = text.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g)?.length ?? 0;
  const withoutCjk = text.replace(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g, ' ');
  const tokens = withoutCjk.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_]/g)?.length ?? 0;
  return Math.max(1, cjk + tokens);
}

/**
 * Deterministic short ID derived from a stable Loro TreeID ("counter@peer").
 * Uses a 32-bit FNV-1a hash formatted in base36 for compact [b:xxxxxx] anchors.
 */
export function toShortId(blockId: TreeID): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < blockId.length; i++) {
    hash ^= blockId.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(6, '0').slice(0, 6);
}

export class LoroDocModel {
  readonly doc: LoroDoc;
  readonly tree: LoroTree;
  readonly undoManager: UndoManager;
  private undoDepth = 0;

  constructor(options: LoroDocModelOptions = {}) {
    this.doc = new LoroDoc();
    if (options.peerId !== undefined) {
      this.doc.setPeerId(options.peerId);
    }
    this.tree = this.doc.getTree('blocks');
    this.tree.enableFractionalIndex(0);

    // UndoManager must be bound AFTER setPeerId.
    this.undoManager = new UndoManager(this.doc, {
      mergeInterval: options.mergeInterval ?? 0,
      maxUndoSteps: 200,
    });
  }

  private getTextContainer(node: LoroTreeNode): LoroText {
    const existing = node.data.get('content');
    if (existing instanceof LoroText) {
      return existing;
    }
    return node.data.getOrCreateContainer('content', new LoroText());
  }

  private requireNode(blockId: TreeID): LoroTreeNode {
    const node = this.tree.getNodeByID(blockId);
    if (!node || node.isDeleted()) {
      throw new Error(`Block not found or deleted: ${blockId}`);
    }
    return node;
  }

  commit(origin = 'local'): void {
    this.doc.commit({ origin });
    this.undoDepth++;
  }

  getUndoDepth(): number {
    return this.undoDepth;
  }

  canUndo(): boolean {
    return this.undoManager.canUndo();
  }

  canRedo(): boolean {
    return this.undoManager.canRedo();
  }

  createBlock(
    text: string,
    type: BlockType = 'paragraph',
    options?: { parentId?: TreeID; index?: number; commit?: boolean; origin?: string },
  ): { blockId: TreeID; shortId: string } {
    const node = this.tree.createNode(options?.parentId, options?.index);
    node.data.set('type', type);
    const content = node.data.setContainer('content', new LoroText());
    if (text.length > 0) {
      content.insert(0, text);
    }
    if (options?.commit !== false) {
      this.commit(options?.origin ?? 'create-block');
    }
    return { blockId: node.id, shortId: toShortId(node.id) };
  }

  moveBlock(blockId: TreeID, newIndex?: number, parentId?: TreeID, commit = true): void {
    this.tree.move(blockId, parentId, newIndex);
    if (commit) {
      this.commit('move-block');
    }
  }

  deleteBlock(blockId: TreeID, commit = true): void {
    this.tree.delete(blockId);
    if (commit) {
      this.commit('delete-block');
    }
  }

  getBlock(blockId: TreeID): BlockSnapshot | null {
    const node = this.tree.getNodeByID(blockId);
    if (!node || node.isDeleted()) return null;
    const content = this.getTextContainer(node);
    const text = content.toString();
    const rawType = node.data.get('type');
    const type: BlockType =
      rawType === 'heading' || rawType === 'paragraph' || rawType === 'quote' || rawType === 'code'
        ? rawType
        : 'paragraph';
    return {
      blockId: node.id,
      shortId: toShortId(node.id),
      parentId: node.parent()?.id,
      index: node.index() ?? 0,
      type,
      text,
      length: text.length,
    };
  }

  /**
   * Returns blocks in deterministic tree depth-first pre-order.
   */
  getBlocks(): BlockSnapshot[] {
    const out: BlockSnapshot[] = [];
    const visit = (nodes: LoroTreeNode[], parentId: TreeID | undefined) => {
      for (const node of nodes) {
        if (node.isDeleted()) continue;
        const content = this.getTextContainer(node);
        const text = content.toString();
        const rawType = node.data.get('type');
        const type: BlockType =
          rawType === 'heading' || rawType === 'paragraph' || rawType === 'quote' || rawType === 'code'
            ? rawType
            : 'paragraph';
        out.push({
          blockId: node.id,
          shortId: toShortId(node.id),
          parentId,
          index: node.index() ?? 0,
          type,
          text,
          length: text.length,
        });
        const children = node.children();
        if (children && children.length > 0) {
          visit(children, node.id);
        }
      }
    };
    visit(this.tree.roots(), undefined);
    return out;
  }

  getText(blockId: TreeID): string {
    const node = this.requireNode(blockId);
    return this.getTextContainer(node).toString();
  }

  insertText(blockId: TreeID, offset: number, text: string, commit = true, origin = 'insert-text'): void {
    if (text.length === 0) return;
    const node = this.requireNode(blockId);
    const content = this.getTextContainer(node);
    const clamped = Math.max(0, Math.min(content.length, offset));
    content.insert(clamped, text);
    if (commit) {
      this.commit(origin);
    }
  }

  deleteText(blockId: TreeID, offset: number, length: number, commit = true, origin = 'delete-text'): void {
    if (length <= 0) return;
    const node = this.requireNode(blockId);
    const content = this.getTextContainer(node);
    const start = Math.max(0, Math.min(content.length, offset));
    const safeLen = Math.min(length, content.length - start);
    if (safeLen <= 0) return;
    content.delete(start, safeLen);
    if (commit) {
      this.commit(origin);
    }
  }

  replaceRange(
    blockId: TreeID,
    start: number,
    end: number,
    text: string,
    commit = true,
    origin = 'replace-range',
  ): void {
    const node = this.requireNode(blockId);
    const content = this.getTextContainer(node);
    const s = Math.max(0, Math.min(content.length, start));
    const e = Math.max(s, Math.min(content.length, end));
    content.splice(s, e - s, text);
    if (commit) {
      this.commit(origin);
    }
  }

  splitBlock(blockId: TreeID, offset: number): { newBlockId: TreeID; caretOffset: number } {
    const blocks = this.getBlocks();
    const idx = blocks.findIndex((b) => b.blockId === blockId);
    if (idx === -1) throw new Error(`Block not found: ${blockId}`);
    const current = blocks[idx]!;
    const node = this.requireNode(blockId);
    const content = this.getTextContainer(node);
    const splitAt = Math.max(0, Math.min(content.length, offset));
    const tail = content.slice(splitAt, content.length);
    if (tail.length > 0) {
      content.delete(splitAt, tail.length);
    }
    const siblingIndex = (node.index() ?? 0) + 1;
    const { blockId: newBlockId } = this.createBlock(tail, 'paragraph', {
      parentId: node.parent()?.id,
      index: siblingIndex,
      commit: false,
    });
    this.commit('split-block');
    return { newBlockId, caretOffset: 0 };
  }

  /**
   * Deletes text spanning two blocks and merges their remaining content atomically.
   * Committed as a single UndoManager step.
   */
  deleteCrossBlockRange(
    startBlockId: TreeID,
    startOffset: number,
    endBlockId: TreeID,
    endOffset: number,
    replacement = '',
  ): { caretBlockId: TreeID; caretOffset: number; deletedText: string } {
    const blocks = this.getBlocks();
    let iStart = blocks.findIndex((b) => b.blockId === startBlockId);
    let iEnd = blocks.findIndex((b) => b.blockId === endBlockId);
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
      const text = this.getText(sBlock);
      const s = Math.max(0, Math.min(text.length, sOff));
      const e = Math.max(s, Math.min(text.length, eOff));
      const deletedText = text.slice(s, e);
      this.replaceRange(sBlock, s, e, replacement, true, 'replace-range');
      return { caretBlockId: sBlock, caretOffset: s + replacement.length, deletedText };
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
    const firstNode = this.requireNode(sBlock);
    const firstContent = this.getTextContainer(firstNode);
    const removeLen = firstContent.length - s;
    firstContent.splice(s, removeLen, replacement + lastTail);

    // Delete intermediate and end blocks from last to first to keep indices tidy.
    for (let i = iEnd; i > iStart; i--) {
      this.tree.delete(blocks[i]!.blockId);
    }

    this.commit('cross-block-delete');
    return {
      caretBlockId: sBlock,
      caretOffset: s + replacement.length,
      deletedText,
    };
  }

  getCursor(blockId: TreeID, offset: number, side: Side = -1): Cursor {
    const node = this.requireNode(blockId);
    const content = this.getTextContainer(node);
    const clamped = Math.max(0, Math.min(content.length, offset));
    const cursor = content.getCursor(clamped, side);
    if (!cursor) {
      throw new Error(`Unable to obtain cursor for block ${blockId} at offset ${clamped}`);
    }
    return cursor;
  }

  resolveCursor(cursor: Cursor): { offset: number; side: Side } {
    const pos = this.doc.getCursorPos(cursor);
    if (!pos) {
      throw new Error('Failed to resolve Loro cursor position');
    }
    return { offset: pos.offset, side: pos.side };
  }

  getFrontiers(): Frontiers {
    return this.doc.frontiers();
  }

  exportSnapshot(): Uint8Array {
    return this.doc.export({ mode: 'snapshot' });
  }

  exportUpdate(): Uint8Array {
    return this.doc.export({ mode: 'update' });
  }

  importUpdate(bytes: Uint8Array): void {
    this.doc.import(bytes);
  }

  undo(): boolean {
    const ok = this.undoManager.undo();
    if (ok) this.undoDepth = Math.max(0, this.undoDepth - 1);
    return ok;
  }

  redo(): boolean {
    const ok = this.undoManager.redo();
    if (ok) this.undoDepth++;
    return ok;
  }

  /**
   * Projects the current CRDT document into compact Anchored Markdown for AI agents.
   */
  toAnchoredMarkdown(): string {
    return this.getBlocks()
      .map((b) => {
        const prefix = b.type === 'heading' ? '# ' : b.type === 'quote' ? '> ' : '';
        return `[b:${b.shortId}] ${prefix}${b.text}`;
      })
      .join('\n');
  }

  measureAnchoredMarkdownVsHtml(verboseHtml: string): AnchoredMarkdownMetrics {
    const markdown = this.toAnchoredMarkdown();
    const markdownChars = markdown.length;
    const htmlChars = verboseHtml.length;
    const charReductionPct = htmlChars === 0 ? 0 : Math.round(((htmlChars - markdownChars) / htmlChars) * 1000) / 10;
    const markdownEstTokens = estimateTokens(markdown);
    const htmlEstTokens = estimateTokens(verboseHtml);
    const tokenReductionPct =
      htmlEstTokens === 0 ? 0 : Math.round(((htmlEstTokens - markdownEstTokens) / htmlEstTokens) * 1000) / 10;

    return {
      markdown,
      markdownChars,
      htmlChars,
      charReductionPct,
      markdownEstTokens,
      htmlEstTokens,
      tokenReductionPct,
    };
  }
}
