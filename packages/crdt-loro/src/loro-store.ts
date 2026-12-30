import {
  normalizeRuns,
  toShortId,
  type AnchorSide,
  type AnchorToken,
  type BlockAttrs,
  type BlockDiffEntry,
  type BlockId,
  type BlockNode,
  type BlockProvenance,
  type BlockType,
  type CadratStore,
  type CreateBlockOptions,
  type FrontierSnapshot,
  type InlineMarkType,
  type InlineMarks,
  type InlineRun,
  type ResolvedAnchor,
  type StoreChangeEvent,
} from '@cadrat/core';
import {
  Cursor,
  LoroDoc,
  LoroText,
  UndoManager,
  type LoroTree,
  type LoroTreeNode,
  type PeerID,
  type TreeID,
} from 'loro-crdt';
import { base64ToBytes, bytesToBase64 } from './base64.js';

export interface LoroCadratStoreOptions {
  peerId?: PeerID | bigint | number;
  mergeInterval?: number;
  maxUndoSteps?: number;
}

function parseBlockType(raw: unknown): BlockType {
  if (typeof raw === 'string' && raw.length > 0) {
    return raw as BlockType;
  }
  return 'paragraph';
}

function parseJsonObject<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || raw.length === 0) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function deltaAttributesToMarks(attrs?: Record<string, unknown>): InlineMarks | undefined {
  if (!attrs) return undefined;
  const marks: InlineMarks = {};
  if (attrs.bold === true) marks.bold = true;
  if (attrs.italic === true) marks.italic = true;
  if (attrs.code === true) marks.code = true;
  if (typeof attrs.link === 'string' && attrs.link.length > 0) marks.link = attrs.link;
  if (typeof attrs.entity === 'string' && attrs.entity.length > 0) marks.entity = attrs.entity;
  return Object.keys(marks).length > 0 ? marks : undefined;
}

function toLoroFrontiers(frontier: FrontierSnapshot): { peer: PeerID; counter: number }[] {
  return frontier.map((f) => ({ peer: f.peer as PeerID, counter: f.counter }));
}

function readNodeSnapshot(node: LoroTreeNode, parentId: BlockId | undefined): BlockNode {
  const existing = node.data.get('content');
  const content = existing instanceof LoroText ? existing : null;
  const text = content ? content.toString() : '';
  const rawRuns: InlineRun[] = [];
  if (content) {
    for (const op of content.toDelta()) {
      if (typeof op.insert === 'string' && op.insert.length > 0) {
        const marks = deltaAttributesToMarks(op.attributes as Record<string, unknown> | undefined);
        rawRuns.push(marks ? { text: op.insert, marks } : { text: op.insert });
      }
    }
  }
  const attrs = parseJsonObject<BlockAttrs>(node.data.get('attrs'), {});
  const rawProv = node.data.get('provenance');
  const provenance =
    typeof rawProv === 'string'
      ? parseJsonObject<BlockProvenance | undefined>(rawProv, undefined)
      : undefined;

  return {
    id: node.id,
    shortId: toShortId(node.id),
    parentId,
    index: node.index() ?? 0,
    type: parseBlockType(node.data.get('type')),
    attrs,
    text,
    runs: normalizeRuns(rawRuns),
    length: text.length,
    provenance,
  };
}

export class LoroCadratStore implements CadratStore {
  readonly doc: LoroDoc;
  readonly tree: LoroTree;
  readonly undoManager: UndoManager;
  private historyMode: 'undo' | 'redo' | null = null;
  private readonly blockCache = new Map<BlockId, BlockNode>();
  private orderedIds: BlockId[] | null = null;
  private blocksCache: BlockNode[] | null = null;

  constructor(options: LoroCadratStoreOptions = {}) {
    this.doc = new LoroDoc();
    if (options.peerId !== undefined) {
      this.doc.setPeerId(options.peerId);
    }

    this.doc.configTextStyle({
      bold: { expand: 'after' },
      italic: { expand: 'after' },
      code: { expand: 'none' },
      link: { expand: 'none' },
      entity: { expand: 'none' },
    });

    this.tree = this.doc.getTree('blocks');
    this.tree.enableFractionalIndex(0);

    // UndoManager MUST be constructed after setPeerId.
    this.undoManager = new UndoManager(this.doc, {
      mergeInterval: options.mergeInterval ?? 0,
      maxUndoSteps: options.maxUndoSteps ?? 200,
    });

    // Register internal cache invalidation BEFORE any external subscriber can attach
    // so remote imports, undo/redo, and checkouts always invalidate before listeners read.
    this.doc.subscribe((ev) => {
      if (ev.by !== 'local' || this.historyMode !== null) {
        this.invalidateAll();
      }
    });
  }

  private invalidateBlock(blockId: BlockId): void {
    this.blockCache.delete(blockId);
    this.blocksCache = null;
  }

  private invalidateAll(): void {
    this.blockCache.clear();
    this.orderedIds = null;
    this.blocksCache = null;
  }

  private getTextContainer(node: LoroTreeNode): LoroText {
    const existing = node.data.get('content');
    if (existing instanceof LoroText) {
      return existing;
    }
    return node.data.getOrCreateContainer('content', new LoroText());
  }

  private requireNode(blockId: BlockId): LoroTreeNode {
    const node = this.tree.getNodeByID(blockId as TreeID);
    if (!node || node.isDeleted()) {
      throw new Error(`Block not found or deleted: ${blockId}`);
    }
    return node;
  }

  private nodeToSnapshot(node: LoroTreeNode, parentId: BlockId | undefined): BlockNode {
    // Ensure container exists on live nodes before reading.
    this.getTextContainer(node);
    return readNodeSnapshot(node, parentId);
  }

  createBlock(text: string, options: CreateBlockOptions = {}): BlockId {
    const node = this.tree.createNode(options.parentId as TreeID | undefined, options.index);
    node.data.set('type', options.type ?? 'paragraph');
    if (options.attrs && Object.keys(options.attrs).length > 0) {
      node.data.set('attrs', JSON.stringify(options.attrs));
    } else {
      node.data.set('attrs', '{}');
    }
    if (options.provenance) {
      node.data.set('provenance', JSON.stringify(options.provenance));
    }
    const content = node.data.setContainer('content', new LoroText());
    if (text.length > 0) {
      content.insert(0, text);
    }
    this.invalidateAll();
    if (options.commit !== false) {
      this.commit(options.origin ?? 'create-block');
    }
    return node.id;
  }

  deleteBlock(blockId: BlockId, commit = true, origin = 'delete-block'): void {
    this.tree.delete(blockId as TreeID);
    this.invalidateAll();
    if (commit) this.commit(origin);
  }

  moveBlock(blockId: BlockId, index?: number, parentId?: BlockId, commit = true, origin = 'move-block'): void {
    this.tree.move(blockId as TreeID, parentId as TreeID | undefined, index);
    this.invalidateAll();
    if (commit) this.commit(origin);
  }

  setBlockType(
    blockId: BlockId,
    type: BlockType,
    attrs?: BlockAttrs,
    commit = true,
    origin = 'set-block-type',
  ): void {
    const node = this.requireNode(blockId);
    node.data.set('type', type);
    if (attrs !== undefined) {
      node.data.set('attrs', JSON.stringify(attrs));
    }
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  updateBlockAttrs(
    blockId: BlockId,
    attrs: Partial<BlockAttrs>,
    commit = true,
    origin = 'update-block-attrs',
  ): void {
    const node = this.requireNode(blockId);
    const current = parseJsonObject<BlockAttrs>(node.data.get('attrs'), {});
    node.data.set('attrs', JSON.stringify({ ...current, ...attrs }));
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  setBlockProvenance(
    blockId: BlockId,
    provenance: BlockProvenance,
    commit = true,
    origin = 'set-provenance',
  ): void {
    const node = this.requireNode(blockId);
    node.data.set('provenance', JSON.stringify(provenance));
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  getBlock(blockId: BlockId): BlockNode | null {
    const cached = this.blockCache.get(blockId);
    if (cached) return cached;
    const node = this.tree.getNodeByID(blockId as TreeID);
    if (!node || node.isDeleted()) return null;
    const snap = this.nodeToSnapshot(node, node.parent()?.id);
    this.blockCache.set(blockId, snap);
    return snap;
  }

  getBlocks(): BlockNode[] {
    if (this.blocksCache !== null) {
      return this.blocksCache.slice();
    }
    if (this.orderedIds !== null) {
      const out: BlockNode[] = [];
      for (const id of this.orderedIds) {
        const snap = this.getBlock(id);
        if (snap) out.push(snap);
      }
      this.blocksCache = out;
      return out.slice();
    }
    const out: BlockNode[] = [];
    const ids: BlockId[] = [];
    const visit = (nodes: LoroTreeNode[], parentId: BlockId | undefined) => {
      for (const node of nodes) {
        if (node.isDeleted()) continue;
        const snap = this.nodeToSnapshot(node, parentId);
        this.blockCache.set(node.id, snap);
        ids.push(node.id);
        out.push(snap);
        const children = node.children();
        if (children && children.length > 0) {
          visit(children, node.id);
        }
      }
    };
    visit(this.tree.roots(), undefined);
    this.orderedIds = ids;
    this.blocksCache = out;
    return out.slice();
  }

  getText(blockId: BlockId): string {
    return this.getTextContainer(this.requireNode(blockId)).toString();
  }

  insertText(blockId: BlockId, offset: number, text: string, commit = true, origin = 'insert-text'): void {
    if (text.length === 0) return;
    const content = this.getTextContainer(this.requireNode(blockId));
    const clamped = Math.max(0, Math.min(content.length, offset));
    content.insert(clamped, text);
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  deleteText(blockId: BlockId, offset: number, length: number, commit = true, origin = 'delete-text'): void {
    if (length <= 0) return;
    const content = this.getTextContainer(this.requireNode(blockId));
    const start = Math.max(0, Math.min(content.length, offset));
    const safeLen = Math.min(length, content.length - start);
    if (safeLen <= 0) return;
    content.delete(start, safeLen);
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  replaceRange(
    blockId: BlockId,
    start: number,
    end: number,
    text: string,
    commit = true,
    origin = 'replace-range',
  ): void {
    const content = this.getTextContainer(this.requireNode(blockId));
    const s = Math.max(0, Math.min(content.length, start));
    const e = Math.max(s, Math.min(content.length, end));
    content.splice(s, e - s, text);
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  setMark(
    blockId: BlockId,
    start: number,
    end: number,
    mark: InlineMarkType,
    value: boolean | string,
    commit = true,
    origin = `mark-${mark}`,
  ): void {
    const content = this.getTextContainer(this.requireNode(blockId));
    const s = Math.max(0, Math.min(content.length, start));
    const e = Math.max(s, Math.min(content.length, end));
    if (e <= s) return;
    content.mark({ start: s, end: e }, mark, value);
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  unsetMark(
    blockId: BlockId,
    start: number,
    end: number,
    mark: InlineMarkType,
    commit = true,
    origin = `unmark-${mark}`,
  ): void {
    const content = this.getTextContainer(this.requireNode(blockId));
    const s = Math.max(0, Math.min(content.length, start));
    const e = Math.max(s, Math.min(content.length, end));
    if (e <= s) return;
    content.unmark({ start: s, end: e }, mark);
    this.invalidateBlock(blockId);
    if (commit) this.commit(origin);
  }

  commit(origin = 'local'): void {
    this.doc.commit({ origin });
  }

  undo(): boolean {
    this.historyMode = 'undo';
    try {
      const ok = this.undoManager.undo();
      this.invalidateAll();
      return ok;
    } finally {
      this.historyMode = null;
    }
  }

  redo(): boolean {
    this.historyMode = 'redo';
    try {
      const ok = this.undoManager.redo();
      this.invalidateAll();
      return ok;
    } finally {
      this.historyMode = null;
    }
  }

  canUndo(): boolean {
    return this.undoManager.canUndo();
  }

  canRedo(): boolean {
    return this.undoManager.canRedo();
  }

  createAnchor(blockId: BlockId, offset: number, side: AnchorSide = -1): AnchorToken {
    const content = this.getTextContainer(this.requireNode(blockId));
    const clamped = Math.max(0, Math.min(content.length, offset));
    const cursor = content.getCursor(clamped, side);
    if (!cursor) {
      throw new Error(`Unable to create anchor on block ${blockId} at offset ${clamped}`);
    }
    return {
      blockId,
      encoded: bytesToBase64(cursor.encode()),
      side,
    };
  }

  resolveAnchor(anchor: AnchorToken): ResolvedAnchor | null {
    const node = this.tree.getNodeByID(anchor.blockId as TreeID);
    if (!node || node.isDeleted()) return null;
    const cursor = Cursor.decode(base64ToBytes(anchor.encoded));
    const pos = this.doc.getCursorPos(cursor);
    if (!pos) return null;
    return {
      blockId: anchor.blockId,
      offset: pos.offset,
      side: pos.side,
    };
  }

  getFrontier(): FrontierSnapshot {
    return this.doc.frontiers().map((op) => ({ peer: op.peer, counter: op.counter }));
  }

  getBlocksAtFrontier(frontier: FrontierSnapshot): BlockNode[] {
    const forked = this.doc.forkAt(toLoroFrontiers(frontier));
    const forkedTree = forked.getTree('blocks');
    const out: BlockNode[] = [];
    const visit = (nodes: LoroTreeNode[], parentId: BlockId | undefined) => {
      for (const node of nodes) {
        if (node.isDeleted()) continue;
        out.push(readNodeSnapshot(node, parentId));
        const children = node.children();
        if (children && children.length > 0) {
          visit(children, node.id);
        }
      }
    };
    visit(forkedTree.roots(), undefined);
    return out;
  }

  diffFromFrontier(frontier: FrontierSnapshot): BlockDiffEntry[] {
    const before = this.getBlocksAtFrontier(frontier);
    const after = this.getBlocks();
    const beforeMap = new Map(before.map((b) => [b.id, b]));
    const afterMap = new Map(after.map((b) => [b.id, b]));
    const entries: BlockDiffEntry[] = [];

    for (const b of before) {
      const a = afterMap.get(b.id);
      if (!a) {
        entries.push({ kind: 'removed', blockId: b.id, beforeText: b.text });
      } else if (a.text !== b.text || a.type !== b.type) {
        entries.push({
          kind: 'modified',
          blockId: b.id,
          beforeText: b.text,
          afterText: a.text,
        });
      } else {
        entries.push({ kind: 'unchanged', blockId: b.id, beforeText: b.text, afterText: a.text });
      }
    }

    for (const a of after) {
      if (!beforeMap.has(a.id)) {
        entries.push({ kind: 'added', blockId: a.id, afterText: a.text });
      }
    }

    return entries;
  }

  restoreFrontier(frontier: FrontierSnapshot, origin = 'restore-checkpoint'): void {
    this.doc.revertTo(toLoroFrontiers(frontier));
    this.invalidateAll();
    this.commit(origin);
  }

  exportSnapshot(): Uint8Array {
    return this.doc.export({ mode: 'snapshot' });
  }

  exportUpdate(): Uint8Array {
    return this.doc.export({ mode: 'update' });
  }

  importUpdate(bytes: Uint8Array): void {
    this.doc.import(bytes);
    this.invalidateAll();
  }

  subscribe(listener: (event: StoreChangeEvent) => void): () => void {
    return this.doc.subscribe((event) => {
      const by: StoreChangeEvent['by'] = this.historyMode
        ? this.historyMode
        : event.by === 'import'
          ? 'remote'
          : event.by === 'checkout'
            ? 'checkout'
            : 'local';
      listener({ by, origin: event.origin });
    });
  }

  subscribeLocalUpdates(listener: (bytes: Uint8Array) => void): () => void {
    return this.doc.subscribeLocalUpdates(listener);
  }
}
