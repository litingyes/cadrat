export type BlockId = string;

export type BuiltinBlockType =
  | 'paragraph'
  | 'heading'
  | 'bullet'
  | 'ordered'
  | 'task'
  | 'quote'
  | 'code'
  | 'divider'
  | 'image'
  | 'table'
  | 'details'
  | 'callout'
  | 'math'
  | 'embed';

export type BlockType = BuiltinBlockType | (string & {});

export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

export type TextAlign = 'left' | 'center' | 'right' | 'justify';

export type CalloutTone = 'info' | 'warning' | 'tip' | 'danger' | 'note';

export type EmbedKind = 'video' | 'audio' | 'embed' | 'bookmark';

export type TableCellAlign = 'left' | 'center' | 'right' | null;

export interface TableCellData {
  text: string;
  colspan?: number;
  rowspan?: number;
}

export interface TableData {
  rows: TableCellData[][];
  headerRow?: boolean;
  colAligns?: TableCellAlign[];
}

export interface BlockAttrs {
  level?: HeadingLevel;
  checked?: boolean;
  language?: string;
  start?: number;
  align?: TextAlign;
  src?: string;
  alt?: string;
  title?: string;
  width?: number | string;
  open?: boolean;
  tone?: CalloutTone;
  table?: TableData;
  kind?: EmbedKind;
  poster?: string;
  aspectRatio?: string;
  display?: 'block';
  beatId?: string;
  expanded?: boolean;
  [key: string]: unknown;
}

export type InlineMarkType =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'underline'
  | 'code'
  | 'highlight'
  | 'subscript'
  | 'superscript'
  | 'color'
  | 'link'
  | 'entity';

export type ToggleableInlineMark =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'underline'
  | 'code'
  | 'highlight'
  | 'subscript'
  | 'superscript';

export interface InlineMarks {
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  underline?: boolean;
  code?: boolean;
  highlight?: boolean | string;
  subscript?: boolean;
  superscript?: boolean;
  color?: string;
  link?: string;
  entity?: string;
}

export interface InlineRun {
  text: string;
  marks?: InlineMarks;
}

export interface BlockProvenance {
  author: 'human' | 'ai';
  proposalId?: string;
  sources?: string[];
  promptSummary?: string;
}

export interface BlockNode {
  id: BlockId;
  shortId: string;
  parentId?: BlockId;
  depth?: number;
  index: number;
  type: BlockType;
  attrs: BlockAttrs;
  text: string;
  runs: InlineRun[];
  length: number;
  provenance?: BlockProvenance;
}

export type AnchorSide = -1 | 0 | 1;

export interface AnchorToken {
  blockId: BlockId;
  /** Opaque base64-encoded relative cursor payload created by the CRDT store. */
  encoded: string;
  side: AnchorSide;
}

export interface ResolvedAnchor {
  blockId: BlockId;
  offset: number;
  side: AnchorSide;
}

export type FrontierSnapshot = ReadonlyArray<{ peer: string; counter: number }>;

export interface CheckpointRecord {
  id: string;
  label: string;
  createdAt: string;
  frontier: FrontierSnapshot;
}

export interface BlockDiffEntry {
  kind: 'added' | 'removed' | 'modified' | 'unchanged';
  blockId: BlockId;
  beforeText?: string;
  afterText?: string;
}

export type DiagnosticSeverity = 'info' | 'warning' | 'error';

export interface DiagnosticQuickFix {
  label: string;
  replacement: string;
  reason?: string;
}

export interface Diagnostic {
  id: string;
  blockId: BlockId;
  start: number;
  end: number;
  severity: DiagnosticSeverity;
  ruleId: string;
  message: string;
  source?: string;
  quickFix?: DiagnosticQuickFix;
}

export interface SearchMatch {
  blockId: BlockId;
  start: number;
  end: number;
}

export type StoreChangeOrigin = 'local' | 'remote' | 'undo' | 'redo' | 'checkout';

export interface StoreChangeEvent {
  by: StoreChangeOrigin;
  origin?: string;
}

export interface AgentBlockPatch {
  op: 'replace_block' | 'insert_after' | 'delete_block';
  /** Accepts either full BlockId or 6-char shortId (with or without leading "b:"). */
  targetId: string;
  type?: BlockType;
  attrs?: BlockAttrs;
  text?: string;
  provenance?: BlockProvenance;
}

export interface CreateBlockOptions {
  type?: BlockType;
  attrs?: BlockAttrs;
  parentId?: BlockId;
  index?: number;
  provenance?: BlockProvenance;
  commit?: boolean;
  origin?: string;
}

export interface CadratStore {
  createBlock(text: string, options?: CreateBlockOptions): BlockId;
  deleteBlock(blockId: BlockId, commit?: boolean, origin?: string): void;
  moveBlock(blockId: BlockId, index?: number, parentId?: BlockId, commit?: boolean, origin?: string): void;
  setBlockType(blockId: BlockId, type: BlockType, attrs?: BlockAttrs, commit?: boolean, origin?: string): void;
  updateBlockAttrs(blockId: BlockId, attrs: Partial<BlockAttrs>, commit?: boolean, origin?: string): void;
  setBlockProvenance(blockId: BlockId, provenance: BlockProvenance, commit?: boolean, origin?: string): void;

  getBlock(blockId: BlockId): BlockNode | null;
  getBlocks(): BlockNode[];
  getText(blockId: BlockId): string;

  insertText(blockId: BlockId, offset: number, text: string, commit?: boolean, origin?: string): void;
  deleteText(blockId: BlockId, offset: number, length: number, commit?: boolean, origin?: string): void;
  replaceRange(blockId: BlockId, start: number, end: number, text: string, commit?: boolean, origin?: string): void;

  setMark(
    blockId: BlockId,
    start: number,
    end: number,
    mark: InlineMarkType,
    value: boolean | string,
    commit?: boolean,
    origin?: string,
  ): void;
  unsetMark(blockId: BlockId, start: number, end: number, mark: InlineMarkType, commit?: boolean, origin?: string): void;

  commit(origin?: string): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;

  createAnchor(blockId: BlockId, offset: number, side?: AnchorSide): AnchorToken;
  resolveAnchor(anchor: AnchorToken): ResolvedAnchor | null;

  getFrontier(): FrontierSnapshot;
  getBlocksAtFrontier?(frontier: FrontierSnapshot): BlockNode[];
  restoreFrontier?(frontier: FrontierSnapshot, origin?: string): void;
  diffFromFrontier?(frontier: FrontierSnapshot): BlockDiffEntry[];
  exportSnapshot(): Uint8Array;
  exportUpdate(): Uint8Array;
  importUpdate(bytes: Uint8Array): void;

  subscribe(listener: (event: StoreChangeEvent) => void): () => void;
  subscribeLocalUpdates?(listener: (bytes: Uint8Array) => void): () => void;
}
