import type { CadratProposalStore, Proposal } from '@cadrat/ai';
import {
  normalizeTableData,
  sanitizeEmbedUrl,
  sanitizeMediaUrl,
  type AnchorToken,
  type BlockId,
  type BlockNode,
  type CadratEditor,
  type HeadingLevel,
  type TextAlign,
  type ToggleableInlineMark,
} from '@cadrat/core';
import {
  insertParsedBlocks,
  parseClipboardHtml,
  parseMarkdownToBlocks,
} from '@cadrat/io-markdown';
import {
  caretPointFromEvent,
  getDomOffsetInContainer,
  moveNodePreservingState,
  setCaretInContainer,
} from './dom-utils.js';
import { attachEditContextToBlock } from './edit-context-adapter.js';
import { HighlightLayerManager, type HighlightSpan } from './highlight-manager.js';
import { renderInlineRuns } from './inline-renderer.js';
import { VirtualWindowCalculator } from './virtual-window.js';

interface BlockPoint {
  blockId: BlockId;
  offset: number;
}

interface MountedBlock {
  row: HTMLElement;
  marker: HTMLElement;
  editable: HTMLElement;
  mediaSlot: HTMLElement | null;
  lastRunsKey: string;
  lastTypeKey: string;
  lastMediaKey: string;
}

export interface CadratDomSelection {
  blockId: BlockId;
  start: number;
  end: number;
}

export interface RemoteCursorRange {
  peerId: string;
  name: string;
  color: string;
  blockId: BlockId;
  anchorOffset: number;
  focusOffset: number;
}

export interface SlashTriggerContext {
  blockId: BlockId;
  offset: number;
  query: string;
  rect: DOMRect | null;
}

export interface SelectionRectContext extends CadratDomSelection {
  rect: DOMRect | null;
}

export type CustomBlockRenderer = (
  block: BlockNode,
  host: HTMLElement,
  editor: CadratEditor,
) => void;

export interface VirtualScrollOptions {
  container: HTMLElement;
  estimatedRowHeight?: number;
  overscan?: number;
}

export interface CadratDomViewOptions {
  /** Number of initial blocks rendered eagerly before applying content-visibility: auto. */
  eagerBlockCount?: number;
  showAnchorLabels?: boolean;
  /** Optional placeholder shown on empty paragraph blocks via CSS data-placeholder. */
  placeholder?: string;
  /** Optional sibling container outside .cadrat-surface for AI Proposal review cards. */
  proposalContainer?: HTMLElement;
  customBlockRenderers?: Record<string, CustomBlockRenderer>;
  /** Opt-in virtual windowing for 50,000+ character documents. */
  virtualScroll?: VirtualScrollOptions;
  /** Opt-in Chromium EditContext experimental input adapter. */
  experimentalEditContext?: boolean;
  onSlashTrigger?: (ctx: SlashTriggerContext | null) => void;
  onSelectionChange?: (ctx: SelectionRectContext | null) => void;
}

const CALLOUT_BADGES: Record<string, string> = {
  note: 'N',
  info: 'i',
  tip: 'T',
  warning: '!',
  danger: '×',
};

const PLAIN_MD_PASTE_RE =
  /^(#{1,6} |[-*+] |\d+\. |> |(---|\*\*\*|___)\s*$|```|\$\$|>>> |\|.*\| |!\[.*\]\(|::[a-z]+\[)/m;

export class CadratDomView {
  readonly surface: HTMLElement;
  readonly highlights: HighlightLayerManager;

  private readonly mounted = new Map<BlockId, MountedBlock>();
  private readonly eagerBlockCount: number;
  private readonly showAnchorLabels: boolean;
  private readonly placeholder: string;
  private readonly unsubEditor: () => void;

  private proposalContainer: HTMLElement | null;
  private proposalStore: CadratProposalStore | null = null;
  private unsubProposals: (() => void) | null = null;
  private remotePresences: RemoteCursorRange[] = [];
  private readonly customBlockRenderers: Record<string, CustomBlockRenderer>;
  private readonly virtualScrollContainer: HTMLElement | null;
  private readonly virtualWindow: VirtualWindowCalculator | null;
  private readonly experimentalEditContext: boolean;
  private readonly editContextCleanups = new Map<BlockId, () => void>();
  private scrollRafPending = false;
  private readonly onScrollBound: (() => void) | null;
  private onSlashTrigger?: (ctx: SlashTriggerContext | null) => void;
  private onSelectionChange?: (ctx: SelectionRectContext | null) => void;

  private composingBlockId: BlockId | null = null;
  private compositionAnchor: AnchorToken | null = null;
  private composingTableCell: { blockId: BlockId; row: number; col: number } | null = null;
  private isEditingTableCell = false;

  private isDragging = false;
  private dragAnchor: BlockPoint | null = null;
  private virtualSel: { anchor: BlockPoint; focus: BlockPoint } | null = null;
  private lastSelection: CadratDomSelection | null = null;

  private readonly onPointerMoveBound: (e: PointerEvent) => void;
  private readonly onPointerUpBound: () => void;
  private readonly onCopyBound: (e: ClipboardEvent) => void;
  private readonly onSelectionChangeBound: () => void;

  constructor(
    container: HTMLElement,
    readonly editor: CadratEditor,
    options: CadratDomViewOptions = {},
  ) {
    this.eagerBlockCount = options.eagerBlockCount ?? 20;
    this.showAnchorLabels = options.showAnchorLabels ?? false;
    this.placeholder = options.placeholder ?? '';
    this.proposalContainer = options.proposalContainer ?? null;
    this.customBlockRenderers = options.customBlockRenderers ?? {};
    this.virtualScrollContainer = options.virtualScroll?.container ?? null;
    this.virtualWindow = options.virtualScroll
      ? new VirtualWindowCalculator(
          options.virtualScroll.estimatedRowHeight ?? 44,
          options.virtualScroll.overscan ?? 10,
        )
      : null;
    this.experimentalEditContext = Boolean(options.experimentalEditContext);
    this.onSlashTrigger = options.onSlashTrigger;
    this.onSelectionChange = options.onSelectionChange;

    this.surface = document.createElement('div');
    this.surface.className = 'cadrat-surface';
    this.surface.setAttribute('role', 'region');
    this.surface.setAttribute('aria-label', 'Cadrat document editor');
    container.replaceChildren(this.surface);

    this.highlights = new HighlightLayerManager(this.virtualScrollContainer);

    if (this.virtualScrollContainer) {
      this.onScrollBound = () => {
        if (this.scrollRafPending) return;
        this.scrollRafPending = true;
        requestAnimationFrame(() => {
          this.scrollRafPending = false;
          this.reconcile();
          this.syncDecorations();
        });
      };
      this.virtualScrollContainer.addEventListener('scroll', this.onScrollBound, { passive: true });
    } else {
      this.onScrollBound = null;
    }

    this.onPointerMoveBound = this.handlePointerMove.bind(this);
    this.onPointerUpBound = this.handlePointerUp.bind(this);
    this.onCopyBound = this.handleCopy.bind(this);
    this.onSelectionChangeBound = () => this.recordNativeSelection();

    this.surface.addEventListener('pointerdown', (e) => this.handlePointerDown(e));
    this.surface.addEventListener('compositionstart', (e) => this.handleCompositionStart(e));
    this.surface.addEventListener('compositionend', (e) => this.handleCompositionEnd(e));
    this.surface.addEventListener('beforeinput', (e) => this.handleBeforeInput(e));
    this.surface.addEventListener('paste', (e) => this.handlePaste(e));
    this.surface.addEventListener('keydown', (e) => this.handleKeyDown(e));
    document.addEventListener('selectionchange', this.onSelectionChangeBound);
    window.addEventListener('pointermove', this.onPointerMoveBound);
    window.addEventListener('pointerup', this.onPointerUpBound);
    document.addEventListener('copy', this.onCopyBound);

    this.unsubEditor = editor.subscribe((evt) => {
      if (evt.reason === 'store') {
        this.reconcile();
        this.proposalStore?.refreshAll();
      }
      this.syncDecorations();
      this.renderProposalWidgets();
    });

    this.reconcile();
    this.syncDecorations();
  }

  destroy(): void {
    this.unsubEditor();
    this.unsubProposals?.();
    this.unsubProposals = null;
    if (this.virtualScrollContainer && this.onScrollBound) {
      this.virtualScrollContainer.removeEventListener('scroll', this.onScrollBound);
    }
    for (const cleanup of this.editContextCleanups.values()) {
      cleanup();
    }
    this.editContextCleanups.clear();
    document.removeEventListener('selectionchange', this.onSelectionChangeBound);
    window.removeEventListener('pointermove', this.onPointerMoveBound);
    window.removeEventListener('pointerup', this.onPointerUpBound);
    document.removeEventListener('copy', this.onCopyBound);
    this.highlights.destroy();
    this.mounted.clear();
    this.surface.remove();
  }

  getMountedBlockCount(): number {
    return this.mounted.size;
  }

  setHooks(hooks: {
    onSlashTrigger?: (ctx: SlashTriggerContext | null) => void;
    onSelectionChange?: (ctx: SelectionRectContext | null) => void;
  }): void {
    this.onSlashTrigger = hooks.onSlashTrigger;
    this.onSelectionChange = hooks.onSelectionChange;
  }

  bindProposals(store: CadratProposalStore | null, proposalContainer?: HTMLElement): void {
    this.unsubProposals?.();
    this.unsubProposals = null;
    this.proposalStore = store;
    if (proposalContainer !== undefined) {
      this.proposalContainer = proposalContainer;
    }
    if (store) {
      this.unsubProposals = store.subscribe(() => {
        this.syncDecorations();
        this.renderProposalWidgets();
      });
    }
    this.syncDecorations();
    this.renderProposalWidgets();
  }

  setRemotePresences(presences: RemoteCursorRange[]): void {
    this.remotePresences = [...presences];
    this.syncDecorations();
  }

  pasteHtml(html: string): boolean {
    const sel = this.getSelection();
    const blockId = sel?.blockId ?? this.editor.getBlocks()[0]?.id;
    if (!blockId) return false;
    const start = sel?.start ?? 0;
    const end = sel?.end ?? 0;
    const parsed = parseClipboardHtml(html);
    if (parsed.length === 0) return false;
    const res = insertParsedBlocks(this.editor.store, blockId, start, end, parsed, 'paste-html');
    this.focusBlock(res.caretBlockId, res.caretOffset);
    return true;
  }

  getBlockElement(blockId: BlockId): HTMLElement | null {
    return this.mounted.get(blockId)?.editable ?? null;
  }

  getBlockRow(blockId: BlockId): HTMLElement | null {
    return this.mounted.get(blockId)?.row ?? null;
  }

  isVirtualSelecting(): boolean {
    return this.virtualSel !== null;
  }

  getSelection(): CadratDomSelection | null {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && sel.focusNode && this.surface.contains(sel.focusNode)) {
      const el = this.findEditable(sel.focusNode);
      if (el?.dataset.blockId) {
        const range = sel.getRangeAt(0);
        const startEl = this.findEditable(range.startContainer);
        if (startEl === el) {
          const s = getDomOffsetInContainer(el, range.startContainer, range.startOffset);
          const e = getDomOffsetInContainer(el, range.endContainer, range.endOffset);
          this.lastSelection = {
            blockId: el.dataset.blockId,
            start: Math.min(s, e),
            end: Math.max(s, e),
          };
          return this.lastSelection;
        }
      }
    }
    return this.lastSelection;
  }

  focusBlock(blockId: BlockId, offset = 0): void {
    const entry = this.mounted.get(blockId);
    if (!entry) return;
    const block = this.editor.getBlock(blockId);
    if (block?.type === 'divider') {
      const box = entry.mediaSlot?.querySelector<HTMLElement>('.cadrat-divider-box');
      box?.focus();
      this.lastSelection = { blockId, start: 0, end: 0 };
      return;
    }
    if (block?.type === 'table') {
      const firstCell = entry.mediaSlot?.querySelector<HTMLElement>('.cadrat-table-cell-editor');
      firstCell?.focus();
      this.lastSelection = { blockId, start: 0, end: 0 };
      return;
    }
    entry.editable.focus();
    setCaretInContainer(entry.editable, offset);
    this.lastSelection = { blockId, start: offset, end: offset };
    this.emitSlashContext(blockId, offset);
  }

  setSelection(blockId: BlockId, start: number, end: number): void {
    const entry = this.mounted.get(blockId);
    if (!entry) return;
    this.virtualSel = null;
    this.paintVirtualSelection();
    entry.editable.focus();
    const sel = window.getSelection();
    if (!sel) return;
    const entries = collectTextNodesFromEl(entry.editable);
    const range = document.createRange();
    if (entries.length === 0) {
      range.setStart(entry.editable, 0);
      range.collapse(true);
    } else {
      const sPt = resolveOffsetPoint(entries, start);
      const ePt = resolveOffsetPoint(entries, end, true);
      if (sPt && ePt) {
        range.setStart(sPt.node, sPt.offset);
        range.setEnd(ePt.node, ePt.offset);
      }
    }
    sel.removeAllRanges();
    sel.addRange(range);
    this.lastSelection = { blockId, start: Math.min(start, end), end: Math.max(start, end) };
    this.onSelectionChange?.({
      ...this.lastSelection,
      rect: range.getBoundingClientRect(),
    });
  }

  selectCrossBlock(startIdx: number, startOff: number, endIdx: number, endOff: number): void {
    const blocks = this.editor.getBlocks();
    const s = blocks[startIdx];
    const e = blocks[endIdx];
    if (!s || !e) return;
    this.virtualSel = {
      anchor: { blockId: s.id, offset: startOff },
      focus: { blockId: e.id, offset: endOff },
    };
    this.paintVirtualSelection();
  }

  getVirtualSelectionText(): string {
    if (!this.virtualSel) return '';
    const norm = this.normalizeVirtual(this.virtualSel);
    if (!norm) return '';
    const { blocks, startIdx, endIdx, start, end } = norm;
    if (startIdx === endIdx) {
      return blocks[startIdx]!.text.slice(start.offset, end.offset);
    }
    const parts = [blocks[startIdx]!.text.slice(start.offset)];
    for (let i = startIdx + 1; i < endIdx; i++) {
      parts.push(blocks[i]!.text);
    }
    parts.push(blocks[endIdx]!.text.slice(0, end.offset));
    return parts.join('\n');
  }

  deleteCurrentVirtualSelection(): boolean {
    if (!this.virtualSel) return false;
    const norm = this.normalizeVirtual(this.virtualSel);
    if (!norm) return false;
    const res = this.editor.deleteCrossBlockRange(
      norm.start.blockId,
      norm.start.offset,
      norm.end.blockId,
      norm.end.offset,
    );
    this.virtualSel = null;
    this.paintVirtualSelection();
    this.focusBlock(res.caret.blockId, res.caret.offset);
    return true;
  }

  toggleMarkOnSelection(mark: ToggleableInlineMark): boolean {
    const sel = this.getSelection();
    if (!sel || sel.end <= sel.start) return false;
    const result = this.editor.toggleMark(sel.blockId, sel.start, sel.end, mark);
    this.setSelection(sel.blockId, sel.start, sel.end);
    return result;
  }

  setHighlightOnSelection(value: boolean | string | null): void {
    const sel = this.getSelection();
    if (!sel || sel.end <= sel.start) return;
    this.editor.setHighlight(sel.blockId, sel.start, sel.end, value);
    this.setSelection(sel.blockId, sel.start, sel.end);
  }

  setTextColorOnSelection(color: string | null): void {
    const sel = this.getSelection();
    if (!sel || sel.end <= sel.start) return;
    this.editor.setTextColor(sel.blockId, sel.start, sel.end, color);
    this.setSelection(sel.blockId, sel.start, sel.end);
  }

  setLinkOnSelection(href: string | null): void {
    const sel = this.getSelection();
    if (!sel || sel.end <= sel.start) return;
    this.editor.setLink(sel.blockId, sel.start, sel.end, href);
    this.setSelection(sel.blockId, sel.start, sel.end);
  }

  setAlignOnSelection(align: TextAlign | null): void {
    const sel = this.getSelection();
    const blockId = sel?.blockId ?? this.editor.getBlocks()[0]?.id;
    if (!blockId) return;
    this.editor.setBlockAlign(blockId, align);
  }

  private recordNativeSelection(): void {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.focusNode || !this.surface.contains(sel.focusNode)) {
      return;
    }
    const el = this.findEditable(sel.focusNode);
    if (!el?.dataset.blockId) return;
    const range = sel.getRangeAt(0);
    if (this.findEditable(range.startContainer) !== el) return;
    const s = getDomOffsetInContainer(el, range.startContainer, range.startOffset);
    const e = getDomOffsetInContainer(el, range.endContainer, range.endOffset);
    this.lastSelection = {
      blockId: el.dataset.blockId,
      start: Math.min(s, e),
      end: Math.max(s, e),
    };
    this.onSelectionChange?.({
      ...this.lastSelection,
      rect: range.getBoundingClientRect(),
    });
    this.emitSlashContext(this.lastSelection.blockId, this.lastSelection.end);
  }

  private emitSlashContext(blockId: BlockId, offset: number): void {
    if (!this.onSlashTrigger) return;
    const block = this.editor.getBlock(blockId);
    if (!block) {
      this.onSlashTrigger(null);
      return;
    }
    const before = block.text.slice(0, offset);
    const match = /(?:^|\s)\/([^\s/]*)$/.exec(before);
    if (!match) {
      this.onSlashTrigger(null);
      return;
    }
    const sel = window.getSelection();
    const rect =
      sel && sel.rangeCount > 0 ? sel.getRangeAt(0).getBoundingClientRect() : null;
    this.onSlashTrigger({
      blockId,
      offset,
      query: match[1] ?? '',
      rect,
    });
  }

  private findEditable(target: EventTarget | Node | null): HTMLElement | null {
    if (!(target instanceof Node)) return null;
    const el = target instanceof HTMLElement ? target : target.parentElement;
    return el?.closest<HTMLElement>('.cadrat-editable') ?? null;
  }

  private computeVisibleBlocks(allBlocks: BlockNode[]): BlockNode[] {
    const hiddenParents = new Set<BlockId>();
    const visible: BlockNode[] = [];
    for (const block of allBlocks) {
      if (block.parentId && hiddenParents.has(block.parentId)) {
        hiddenParents.add(block.id);
        continue;
      }
      visible.push(block);
      if (block.type === 'details' && block.attrs.open === false) {
        hiddenParents.add(block.id);
      }
    }
    return visible;
  }

  private reconcile(): void {
    const allBlocks = this.editor.getBlocks();
    const blocks = this.computeVisibleBlocks(allBlocks);
    const aliveIds = new Set<BlockId>(blocks.map((b) => b.id));

    let windowStart = 0;
    let windowEnd = blocks.length - 1;
    if (this.virtualWindow && this.virtualScrollContainer) {
      this.virtualWindow.prune(aliveIds);
      const win = this.virtualWindow.compute(
        blocks.map((b) => b.id),
        this.virtualScrollContainer.scrollTop,
        this.virtualScrollContainer.clientHeight || 600,
      );
      windowStart = win.startIdx;
      windowEnd = win.endIdx;
      this.surface.style.paddingTop = `${win.paddingTop}px`;
      this.surface.style.paddingBottom = `${win.paddingBottom}px`;
    } else {
      this.surface.style.paddingTop = '';
      this.surface.style.paddingBottom = '';
    }

    const mountIds = new Set<BlockId>();
    for (let i = windowStart; i <= windowEnd; i++) {
      if (blocks[i]) mountIds.add(blocks[i]!.id);
    }
    if (this.composingBlockId && aliveIds.has(this.composingBlockId)) {
      mountIds.add(this.composingBlockId);
    }

    for (const [id, entry] of this.mounted) {
      if (!mountIds.has(id)) {
        this.editContextCleanups.get(id)?.();
        this.editContextCleanups.delete(id);
        this.highlights.unregisterBlock(id);
        entry.row.remove();
        this.mounted.delete(id);
      }
    }

    const depthById = new Map<BlockId, number>();
    const orderedCounters = new Map<string, number>();
    let domIndex = 0;
    const measureIds: BlockId[] = [];

    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!;
      const depth =
        typeof block.depth === 'number'
          ? block.depth
          : block.parentId
            ? (depthById.get(block.parentId) ?? 0) + 1
            : 0;
      depthById.set(block.id, depth);

      const parentKey = `${block.parentId ?? 'root'}:${depth}`;
      let orderedCounter = 0;
      if (block.type === 'ordered') {
        const prev = orderedCounters.get(parentKey);
        orderedCounter = prev === undefined ? (block.attrs.start ?? 1) : prev + 1;
        orderedCounters.set(parentKey, orderedCounter);
      } else {
        orderedCounters.delete(parentKey);
      }

      if (!mountIds.has(block.id)) continue;

      let entry = this.mounted.get(block.id);
      let needsMeasure = false;
      if (!entry) {
        entry = this.createBlockRow(block);
        this.mounted.set(block.id, entry);
        needsMeasure = true;
        if (this.experimentalEditContext) {
          const cleanup = attachEditContextToBlock(entry.editable, block.text, (u) => {
            this.editor.insertText(block.id, u.start, u.end, u.text);
          });
          if (cleanup) this.editContextCleanups.set(block.id, cleanup);
        }
      }

      // Only apply content-visibility: auto strictly below the initial fold when not windowed.
      entry.row.classList.toggle('cadrat-deferred', !this.virtualWindow && i >= this.eagerBlockCount);
      entry.row.dataset.type = block.type;
      entry.row.dataset.depth = String(depth);
      entry.row.style.setProperty('--cadrat-depth', String(depth));

      if (block.type === 'callout') {
        entry.row.dataset.tone = String(block.attrs.tone ?? 'info');
      } else {
        delete entry.row.dataset.tone;
      }

      if (block.type === 'details') {
        entry.row.dataset.open = block.attrs.open === false ? 'false' : 'true';
      } else {
        delete entry.row.dataset.open;
      }

      entry.editable.dataset.type = block.type;
      if (block.type === 'heading') {
        entry.editable.dataset.level = String(block.attrs.level ?? 1);
      } else {
        delete entry.editable.dataset.level;
      }
      if (block.attrs.align) {
        entry.editable.dataset.align = String(block.attrs.align);
      } else {
        delete entry.editable.dataset.align;
      }

      if (block.type === 'image' || block.type === 'embed') {
        entry.editable.dataset.placeholder = 'Add a caption…';
      } else if (block.type === 'details') {
        entry.editable.dataset.placeholder = 'Summary…';
      } else if (block.type === 'code') {
        entry.editable.dataset.placeholder = 'Code…';
      } else if (block.type === 'math') {
        entry.editable.dataset.placeholder = 'LaTeX formula…';
      } else if (block.type === 'paragraph' && this.placeholder) {
        entry.editable.dataset.placeholder = this.placeholder;
      } else {
        delete entry.editable.dataset.placeholder;
      }

      const hideEditable = block.type === 'divider' || block.type === 'table';
      entry.editable.hidden = hideEditable;

      const typeKey = `${block.type}:${depth}:${block.attrs.level ?? ''}:${block.attrs.checked ?? ''}:${block.attrs.tone ?? ''}:${block.attrs.open ?? ''}:${block.attrs.start ?? ''}:${orderedCounter}:${this.showAnchorLabels ? block.shortId : ''}`;
      if (entry.lastTypeKey !== typeKey) {
        this.updateMarker(entry.marker, block, orderedCounter, depth);
        this.updateCustomChrome(entry.row, block);
        entry.lastTypeKey = typeKey;
        needsMeasure = true;
      }

      // Structured/media chrome slot (divider, image, table, code header, math header, embed)
      if (this.updateMediaSlot(entry, block)) {
        needsMeasure = true;
      }

      // IME Isolation Sandbox: never mutate DOM of actively composing block.
      if (hideEditable) {
        if (entry.lastRunsKey !== '__hidden__') {
          entry.editable.replaceChildren();
          entry.lastRunsKey = '__hidden__';
          this.highlights.invalidateBlock(block.id);
        }
      } else if (this.composingBlockId !== block.id) {
        const runsKey = JSON.stringify(block.runs);
        if (entry.lastRunsKey !== runsKey) {
          renderInlineRuns(entry.editable, block.runs);
          entry.lastRunsKey = runsKey;
          this.highlights.invalidateBlock(block.id);
          needsMeasure = true;
        }
      }

      // Reposition row using moveBefore() when connected & supported (fallback: insertBefore).
      const refNode = this.surface.children[domIndex] ?? null;
      if (entry.row !== refNode) {
        moveNodePreservingState(this.surface, entry.row, refNode);
      }
      domIndex++;
      this.highlights.registerBlock(block.id, entry.editable);
      if (this.virtualWindow && needsMeasure) {
        measureIds.push(block.id);
      }
    }

    if (this.virtualWindow && measureIds.length > 0) {
      for (const id of measureIds) {
        const entry = this.mounted.get(id);
        if (!entry) continue;
        const h = entry.row.getBoundingClientRect().height;
        if (h > 0) this.virtualWindow.setHeight(id, h);
      }
    }

    if (this.virtualSel) {
      this.paintVirtualSelection();
    }
  }

  private createBlockRow(block: BlockNode): MountedBlock {
    const row = document.createElement('div');
    row.className = 'cadrat-block-row';
    row.dataset.blockId = block.id;
    row.dataset.shortId = block.shortId;

    const marker = document.createElement('div');
    marker.className = 'cadrat-marker';
    marker.setAttribute('contenteditable', 'false');

    const editable = document.createElement('div');
    editable.className = 'cadrat-editable';
    editable.setAttribute('contenteditable', 'plaintext-only');
    editable.setAttribute('spellcheck', 'false');
    editable.dataset.blockId = block.id;

    row.append(marker, editable);
    return {
      row,
      marker,
      editable,
      mediaSlot: null,
      lastRunsKey: '',
      lastTypeKey: '',
      lastMediaKey: '',
    };
  }

  private ensureMediaSlot(entry: MountedBlock): HTMLElement {
    if (!entry.mediaSlot) {
      const slot = document.createElement('div');
      slot.className = 'cadrat-block-media';
      slot.setAttribute('contenteditable', 'false');
      entry.row.insertBefore(slot, entry.editable);
      entry.mediaSlot = slot;
    }
    return entry.mediaSlot;
  }

  private updateMediaSlot(entry: MountedBlock, block: BlockNode): boolean {
    const needsSlot =
      block.type === 'divider' ||
      block.type === 'image' ||
      block.type === 'table' ||
      block.type === 'code' ||
      block.type === 'math' ||
      block.type === 'embed';

    if (!needsSlot) {
      if (entry.mediaSlot) {
        entry.mediaSlot.remove();
        entry.mediaSlot = null;
        entry.lastMediaKey = '';
        return true;
      }
      return false;
    }

    if (block.type === 'table') {
      const table = normalizeTableData(block.attrs.table);
      const rCount = table.rows.length;
      const cCount = table.rows[0]?.length ?? 1;
      const structKey = `table:${rCount}x${cCount}:${table.headerRow ? 1 : 0}:${JSON.stringify(table.colAligns ?? [])}`;
      const slot = this.ensureMediaSlot(entry);

      if (entry.lastMediaKey !== structKey || !slot.querySelector('.cadrat-table-wrapper')) {
        slot.replaceChildren(this.buildTableWidget(block, table, slot));
        entry.lastMediaKey = structKey;
        return true;
      }

      // Incrementally patch cell text without tearing down active cell focus or composition.
      const cells = slot.querySelectorAll<HTMLElement>('.cadrat-table-cell-editor');
      for (const cell of cells) {
        const r = Number(cell.dataset.row);
        const c = Number(cell.dataset.col);
        if (
          this.composingTableCell &&
          this.composingTableCell.blockId === block.id &&
          this.composingTableCell.row === r &&
          this.composingTableCell.col === c
        ) {
          continue;
        }
        const expected = table.rows[r]?.[c]?.text ?? '';
        if (cell.textContent !== expected && !this.isEditingTableCell) {
          cell.textContent = expected;
        }
      }
      return false;
    }

    if (block.type === 'divider') {
      const mediaKey = 'divider';
      if (entry.lastMediaKey === mediaKey && entry.mediaSlot) return false;
      const slot = this.ensureMediaSlot(entry);
      const box = document.createElement('div');
      box.className = 'cadrat-divider-box';
      box.tabIndex = 0;
      box.setAttribute('role', 'separator');
      box.setAttribute('aria-label', 'Horizontal rule');
      const hr = document.createElement('hr');
      hr.className = 'cadrat-divider-line';
      box.append(hr);
      box.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const target = this.editor.splitBlock(block.id, 0, 0);
          this.focusBlock(target.blockId, target.offset);
        } else if (e.key === 'Backspace' || e.key === 'Delete') {
          e.preventDefault();
          const target = this.editor.deleteBackward(block.id, 0, 0);
          this.focusBlock(target.blockId, target.offset);
        } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          e.preventDefault();
          const vis = this.computeVisibleBlocks(this.editor.getBlocks());
          const idx = vis.findIndex((b) => b.id === block.id);
          const next = e.key === 'ArrowDown' ? vis[idx + 1] : vis[idx - 1];
          if (next) this.focusBlock(next.id, 0);
        }
      });
      slot.replaceChildren(box);
      entry.lastMediaKey = mediaKey;
      return true;
    }

    if (block.type === 'image') {
      const safeSrc = sanitizeMediaUrl(typeof block.attrs.src === 'string' ? block.attrs.src : undefined);
      const alt = String(block.attrs.alt ?? '');
      const title = String(block.attrs.title ?? '');
      const width = block.attrs.width ?? '';
      const align = String(block.attrs.align ?? '');
      const mediaKey = `image:${safeSrc ?? ''}:${alt}:${title}:${width}:${align}`;
      if (entry.lastMediaKey === mediaKey && entry.mediaSlot) return false;

      const slot = this.ensureMediaSlot(entry);
      const fig = document.createElement('figure');
      fig.className = 'cadrat-image-figure';
      if (align) fig.dataset.align = align;
      if (safeSrc) {
        const img = document.createElement('img');
        img.className = 'cadrat-image-el';
        img.src = safeSrc;
        img.alt = alt;
        if (title) img.title = title;
        img.loading = 'lazy';
        img.decoding = 'async';
        if (typeof width === 'number' && width > 0) {
          img.style.maxWidth = `${width}px`;
        } else if (typeof width === 'string' && /^\d+(?:px|%)?$/.test(width.trim())) {
          img.style.maxWidth = width.trim().match(/^\d+$/) ? `${width.trim()}px` : width.trim();
        }
        fig.append(img);
      } else {
        const placeholder = document.createElement('div');
        placeholder.className = 'cadrat-media-placeholder';
        placeholder.textContent = 'Invalid or missing image URL';
        fig.append(placeholder);
      }
      slot.replaceChildren(fig);
      entry.lastMediaKey = mediaKey;
      return true;
    }

    if (block.type === 'code') {
      const lang = String(block.attrs.language ?? '');
      const mediaKey = `code:${lang}`;
      const slot = this.ensureMediaSlot(entry);
      const existingInput = slot.querySelector<HTMLInputElement>('.cadrat-code-lang-input');
      if (existingInput && document.activeElement === existingInput) {
        return false;
      }
      if (entry.lastMediaKey === mediaKey && existingInput) return false;

      const bar = document.createElement('div');
      bar.className = 'cadrat-code-header';
      const label = document.createElement('span');
      label.className = 'cadrat-code-badge';
      label.textContent = 'CODE';
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cadrat-code-lang-input';
      input.value = lang;
      input.placeholder = 'language';
      input.setAttribute('aria-label', 'Code block language');
      input.addEventListener('change', () => {
        this.editor.setCodeLanguage(block.id, input.value);
      });
      bar.append(label, input);
      slot.replaceChildren(bar);
      entry.lastMediaKey = mediaKey;
      return true;
    }

    if (block.type === 'math') {
      const mediaKey = 'math';
      if (entry.lastMediaKey === mediaKey && entry.mediaSlot) return false;
      const slot = this.ensureMediaSlot(entry);
      const bar = document.createElement('div');
      bar.className = 'cadrat-math-header';
      const badge = document.createElement('span');
      badge.className = 'cadrat-math-badge';
      badge.textContent = 'TeX';
      bar.append(badge);
      slot.replaceChildren(bar);
      entry.lastMediaKey = mediaKey;
      return true;
    }

    // embed (video, audio, allowlisted iframe, bookmark fallback)
    const reqKind = block.attrs.kind ?? 'bookmark';
    const rawSrc = typeof block.attrs.src === 'string' ? block.attrs.src : undefined;
    const sanitized = sanitizeEmbedUrl(rawSrc, reqKind);
    const title = String(block.attrs.title ?? '');
    const poster = sanitizeMediaUrl(typeof block.attrs.poster === 'string' ? block.attrs.poster : undefined);
    const aspectRatio = String(block.attrs.aspectRatio ?? '');
    const mediaKey = `embed:${sanitized?.resolvedKind ?? reqKind}:${sanitized?.url ?? ''}:${title}:${poster ?? ''}:${aspectRatio}`;
    if (entry.lastMediaKey === mediaKey && entry.mediaSlot) return false;

    const slot = this.ensureMediaSlot(entry);
    const wrap = document.createElement('div');
    wrap.className = 'cadrat-embed-box';
    if (!sanitized) {
      const ph = document.createElement('div');
      ph.className = 'cadrat-media-placeholder';
      ph.textContent = 'Invalid or missing embed URL';
      wrap.append(ph);
    } else if (sanitized.resolvedKind === 'video') {
      const video = document.createElement('video');
      video.className = 'cadrat-embed-video';
      video.controls = true;
      video.preload = 'metadata';
      video.src = sanitized.url;
      if (poster) video.poster = poster;
      if (title) video.setAttribute('aria-label', title);
      wrap.append(video);
    } else if (sanitized.resolvedKind === 'audio') {
      const audio = document.createElement('audio');
      audio.className = 'cadrat-embed-audio';
      audio.controls = true;
      audio.preload = 'metadata';
      audio.src = sanitized.url;
      if (title) audio.setAttribute('aria-label', title);
      wrap.append(audio);
    } else if (sanitized.resolvedKind === 'embed') {
      const frameWrap = document.createElement('div');
      frameWrap.className = 'cadrat-embed-frame-wrap';
      if (aspectRatio && /^\d+\s*\/\s*\d+$/.test(aspectRatio)) {
        frameWrap.style.aspectRatio = aspectRatio;
      }
      const iframe = document.createElement('iframe');
      iframe.className = 'cadrat-embed-iframe';
      iframe.src = sanitized.url;
      iframe.title = title || 'Embedded content';
      iframe.loading = 'lazy';
      iframe.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-presentation');
      iframe.setAttribute('referrerpolicy', 'no-referrer');
      iframe.allowFullscreen = true;
      frameWrap.append(iframe);
      wrap.append(frameWrap);
    } else {
      const card = document.createElement('a');
      card.className = 'cadrat-embed-bookmark';
      card.href = sanitized.url;
      card.target = '_blank';
      card.rel = 'noopener noreferrer';
      const strong = document.createElement('strong');
      strong.className = 'cadrat-embed-bookmark-title';
      strong.textContent = title || sanitized.url;
      const urlSpan = document.createElement('span');
      urlSpan.className = 'cadrat-embed-bookmark-url';
      urlSpan.textContent = sanitized.url;
      card.append(strong, urlSpan);
      wrap.append(card);
    }
    slot.replaceChildren(wrap);
    entry.lastMediaKey = mediaKey;
    return true;
  }

  private buildTableWidget(
    block: BlockNode,
    table: ReturnType<typeof normalizeTableData>,
    slot: HTMLElement,
  ): HTMLElement {
    const container = document.createElement('div');
    container.className = 'cadrat-table-block';

    const controls = document.createElement('div');
    controls.className = 'cadrat-table-controls';
    const mkBtn = (label: string, title: string, onClick: () => void) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cadrat-table-btn';
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener('click', onClick);
      return btn;
    };
    controls.append(
      mkBtn('+ Row', 'Add row', () => this.editor.addTableRow(block.id)),
      mkBtn('+ Col', 'Add column', () => this.editor.addTableColumn(block.id)),
      mkBtn('− Row', 'Remove last row', () => this.editor.deleteTableRow(block.id, table.rows.length - 1)),
      mkBtn('− Col', 'Remove last column', () => this.editor.deleteTableColumn(block.id, (table.rows[0]?.length ?? 1) - 1)),
      mkBtn('Header', 'Toggle header row', () => this.editor.toggleTableHeaderRow(block.id)),
    );

    const wrapper = document.createElement('div');
    wrapper.className = 'cadrat-table-wrapper';
    wrapper.tabIndex = 0;
    wrapper.setAttribute('role', 'region');
    wrapper.setAttribute('aria-label', 'Editable table');

    const tbl = document.createElement('table');
    tbl.className = 'cadrat-table';
    const thead = document.createElement('thead');
    const tbody = document.createElement('tbody');
    const colCount = table.rows[0]?.length ?? 1;

    const focusCell = (r: number, c: number) => {
      const cell = slot.querySelector<HTMLElement>(
        `.cadrat-table-cell-editor[data-row="${r}"][data-col="${c}"]`,
      );
      if (cell) {
        cell.focus();
        setCaretInContainer(cell, (cell.textContent ?? '').length);
      }
    };

    const makeCellEl = (rIdx: number, cIdx: number, isHeader: boolean) => {
      const cellData = table.rows[rIdx]?.[cIdx] ?? { text: '' };
      const cellEl = document.createElement(isHeader ? 'th' : 'td');
      const align = table.colAligns?.[cIdx];
      if (align) cellEl.style.textAlign = align;
      if (cellData.colspan && cellData.colspan > 1) cellEl.colSpan = cellData.colspan;
      if (cellData.rowspan && cellData.rowspan > 1) cellEl.rowSpan = cellData.rowspan;

      const editorDiv = document.createElement('div');
      editorDiv.className = 'cadrat-table-cell-editor';
      editorDiv.setAttribute('contenteditable', 'plaintext-only');
      editorDiv.setAttribute('spellcheck', 'false');
      editorDiv.dataset.tableBlockId = block.id;
      editorDiv.dataset.row = String(rIdx);
      editorDiv.dataset.col = String(cIdx);
      editorDiv.textContent = cellData.text;

      editorDiv.addEventListener('compositionstart', () => {
        this.composingTableCell = { blockId: block.id, row: rIdx, col: cIdx };
      });
      editorDiv.addEventListener('compositionend', () => {
        this.composingTableCell = null;
        this.isEditingTableCell = true;
        try {
          this.editor.setTableCell(block.id, rIdx, cIdx, editorDiv.textContent ?? '');
        } finally {
          this.isEditingTableCell = false;
        }
      });
      editorDiv.addEventListener('input', () => {
        if (this.composingTableCell) return;
        this.isEditingTableCell = true;
        try {
          this.editor.setTableCell(block.id, rIdx, cIdx, editorDiv.textContent ?? '');
        } finally {
          this.isEditingTableCell = false;
        }
      });
      editorDiv.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const curRows = this.editor.getBlock(block.id)?.attrs.table?.rows.length ?? table.rows.length;
          if (e.shiftKey) {
            if (cIdx > 0) focusCell(rIdx, cIdx - 1);
            else if (rIdx > 0) focusCell(rIdx - 1, colCount - 1);
          } else {
            if (cIdx + 1 < colCount) {
              focusCell(rIdx, cIdx + 1);
            } else if (rIdx + 1 < curRows) {
              focusCell(rIdx + 1, 0);
            } else {
              this.editor.addTableRow(block.id);
              requestAnimationFrame(() => focusCell(rIdx + 1, 0));
            }
          }
          return;
        }
        const mod = e.metaKey || e.ctrlKey;
        if (mod && e.key.toLowerCase() === 'z') {
          e.preventDefault();
          if (e.shiftKey) this.editor.redo();
          else this.editor.undo();
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          editorDiv.blur();
        }
      });

      cellEl.append(editorDiv);
      return cellEl;
    };

    for (let rIdx = 0; rIdx < table.rows.length; rIdx++) {
      const tr = document.createElement('tr');
      const isHeader = Boolean(table.headerRow && rIdx === 0);
      for (let cIdx = 0; cIdx < colCount; cIdx++) {
        tr.append(makeCellEl(rIdx, cIdx, isHeader));
      }
      if (isHeader) {
        thead.append(tr);
      } else {
        tbody.append(tr);
      }
    }

    if (thead.childElementCount > 0) tbl.append(thead);
    tbl.append(tbody);
    wrapper.append(tbl);
    container.append(controls, wrapper);
    return container;
  }

  private updateMarker(
    marker: HTMLElement,
    block: BlockNode,
    orderedNum: number,
    depth: number,
  ): void {
    const children: Node[] = [];
    if (this.showAnchorLabels) {
      const anchor = document.createElement('span');
      anchor.className = 'cadrat-anchor-id';
      anchor.textContent = block.shortId;
      children.push(anchor);
    }

    if (block.type === 'bullet') {
      const dot = document.createElement('span');
      dot.className = 'cadrat-bullet-dot';
      dot.textContent = depth % 3 === 0 ? '•' : depth % 3 === 1 ? '◦' : '▪';
      children.push(dot);
    } else if (block.type === 'ordered') {
      const num = document.createElement('span');
      num.className = 'cadrat-ordered-num';
      num.textContent = `${orderedNum}.`;
      children.push(num);
    } else if (block.type === 'task') {
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'cadrat-task-checkbox';
      cb.checked = Boolean(block.attrs.checked);
      cb.setAttribute('aria-label', 'Toggle task completion');
      cb.addEventListener('change', () => {
        this.editor.toggleTaskChecked(block.id);
      });
      children.push(cb);
    } else if (block.type === 'details') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cadrat-details-toggle';
      const isOpen = block.attrs.open !== false;
      btn.setAttribute('aria-expanded', String(isOpen));
      btn.setAttribute('aria-label', isOpen ? 'Collapse section' : 'Expand section');
      btn.textContent = '▾';
      btn.addEventListener('click', () => {
        this.editor.toggleDetailsOpen(block.id);
      });
      children.push(btn);
    } else if (block.type === 'callout') {
      const tone = String(block.attrs.tone ?? 'info');
      const badge = document.createElement('span');
      badge.className = `cadrat-callout-badge tone-${tone}`;
      badge.textContent = CALLOUT_BADGES[tone] ?? 'i';
      children.push(badge);
    } else if (block.type === 'scene-beat') {
      const beat = document.createElement('span');
      beat.className = 'cadrat-beat-badge';
      beat.textContent = 'BEAT';
      children.push(beat);
    }
    marker.replaceChildren(...children);
  }

  private updateCustomChrome(row: HTMLElement, block: BlockNode): void {
    const existing = row.querySelector<HTMLElement>('.cadrat-custom-slot');
    const renderer = this.customBlockRenderers[block.type];
    if (!renderer) {
      existing?.remove();
      return;
    }
    const slot = existing ?? document.createElement('div');
    slot.className = 'cadrat-custom-slot';
    slot.setAttribute('contenteditable', 'false');
    slot.removeAttribute('data-cadrat-error');
    if (!existing) {
      row.append(slot);
    }
    // Strict per-block error boundary so a faulty plugin never crashes the document.
    try {
      slot.replaceChildren();
      renderer(block, slot, this.editor);
    } catch (err) {
      slot.dataset.cadratError = 'true';
      const fallback = document.createElement('span');
      fallback.className = 'cadrat-plugin-error';
      fallback.textContent = `Plugin error (${block.type}): ${err instanceof Error ? err.message : String(err)}`;
      slot.replaceChildren(fallback);
    }
  }

  syncDecorations(): void {
    const searchSpans: HighlightSpan[] = this.editor
      .getSearchMatches()
      .map((m) => ({ blockId: m.blockId, start: m.start, end: m.end }));
    const warnSpans: HighlightSpan[] = [];
    const errSpans: HighlightSpan[] = [];

    for (const diag of this.editor.getDiagnostics()) {
      const span: HighlightSpan = { blockId: diag.blockId, start: diag.start, end: diag.end };
      if (diag.severity === 'error') {
        errSpans.push(span);
      } else {
        warnSpans.push(span);
      }
    }

    const remoteSpans: HighlightSpan[] = [];
    for (const p of this.remotePresences) {
      const s = Math.min(p.anchorOffset, p.focusOffset);
      const e = Math.max(p.anchorOffset, p.focusOffset);
      if (e > s) {
        remoteSpans.push({ blockId: p.blockId, start: s, end: e });
      }
    }

    const aiDelSpans: HighlightSpan[] = [];
    if (this.proposalStore) {
      for (const prop of this.proposalStore.list()) {
        if (
          prop.kind === 'inline_patch' &&
          (prop.status === 'streaming' || prop.status === 'ready' || prop.status === 'conflict')
        ) {
          aiDelSpans.push({
            blockId: prop.targetBlockId,
            start: prop.resolvedStart,
            end: prop.resolvedEnd,
          });
        }
      }
    }

    this.highlights.setLayer('cadrat-search', searchSpans, true);
    this.highlights.setLayer('cadrat-lint-warn', warnSpans, true);
    this.highlights.setLayer('cadrat-lint-error', errSpans, true);
    this.highlights.setLayer('cadrat-remote-sel', remoteSpans, true);
    this.highlights.setLayer('cadrat-ai-diff-del', aiDelSpans, true);
  }

  private renderProposalWidgets(): void {
    const host = this.proposalContainer;
    if (!host) return;
    if (!this.proposalStore) {
      host.replaceChildren();
      return;
    }

    const active: Proposal[] = this.proposalStore
      .list()
      .filter((p) => p.status === 'streaming' || p.status === 'ready' || p.status === 'conflict');

    if (active.length === 0) {
      host.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const prop of active) {
      const card = document.createElement('div');
      card.className = `cadrat-proposal-card ${prop.status === 'conflict' ? 'is-conflict' : ''}`;
      card.setAttribute('contenteditable', 'false');
      card.dataset.proposalId = prop.id;

      const meta = document.createElement('div');
      meta.className = 'cadrat-proposal-meta';
      const pill = document.createElement('span');
      pill.className = `cadrat-status-pill ${prop.status}`;
      pill.textContent = prop.rebased ? `${prop.status} · rebased` : prop.status;
      meta.append(
        pill,
        document.createTextNode(` · ${prop.kind} · ${prop.reason} · ${prop.provenance.source}`),
      );

      const preview = document.createElement('div');
      preview.className = 'cadrat-proposal-preview';
      if (prop.kind === 'inline_ghost') {
        preview.textContent = `Ghost: +${prop.proposedText}`;
      } else if (prop.kind === 'inline_patch') {
        preview.textContent =
          prop.status === 'conflict'
            ? `原文: "${prop.originalSlice}"\n当前: "${prop.currentSliceAtResolved}"\n提案: "${prop.proposedText}"`
            : `- ${prop.originalSlice}\n+ ${prop.proposedText}`;
      } else {
        preview.textContent = `[${prop.op}] ${prop.blocks.map((b) => b.text).join(' / ')}`;
      }

      const actions = document.createElement('div');
      actions.className = 'cadrat-proposal-actions';
      const acceptBtn = document.createElement('button');
      acceptBtn.type = 'button';
      acceptBtn.className = 'cadrat-proposal-btn accept';
      acceptBtn.textContent = 'Accept';
      acceptBtn.disabled = prop.status !== 'ready';
      acceptBtn.addEventListener('click', () => {
        this.proposalStore?.accept(prop.id);
      });

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'cadrat-proposal-btn reject';
      rejectBtn.textContent = 'Reject';
      rejectBtn.addEventListener('click', () => {
        this.proposalStore?.reject(prop.id);
      });

      actions.append(acceptBtn, rejectBtn);
      card.append(meta, preview, actions);
      frag.append(card);
    }

    host.replaceChildren(frag);
  }

  private normalizeVirtual(sel: { anchor: BlockPoint; focus: BlockPoint }) {
    const blocks = this.editor.getBlocks();
    let iA = blocks.findIndex((b) => b.id === sel.anchor.blockId);
    let iB = blocks.findIndex((b) => b.id === sel.focus.blockId);
    if (iA === -1 || iB === -1) return null;
    let start = sel.anchor;
    let end = sel.focus;
    if (iA > iB || (iA === iB && start.offset > end.offset)) {
      [iA, iB] = [iB, iA];
      [start, end] = [end, start];
    }
    return { blocks, startIdx: iA, endIdx: iB, start, end };
  }

  private paintVirtualSelection(): void {
    if (!this.virtualSel) {
      this.highlights.clearLayer('cadrat-selection');
      this.surface.classList.remove('cadrat-virtual-selecting');
      return;
    }
    const norm = this.normalizeVirtual(this.virtualSel);
    if (!norm) {
      this.virtualSel = null;
      this.highlights.clearLayer('cadrat-selection');
      this.surface.classList.remove('cadrat-virtual-selecting');
      return;
    }
    const spans: HighlightSpan[] = [];
    for (let i = norm.startIdx; i <= norm.endIdx; i++) {
      const blk = norm.blocks[i]!;
      const s = i === norm.startIdx ? norm.start.offset : 0;
      const e = i === norm.endIdx ? norm.end.offset : blk.length;
      if (e > s) spans.push({ blockId: blk.id, start: s, end: e });
    }
    window.getSelection()?.removeAllRanges();
    this.surface.classList.add('cadrat-virtual-selecting');
    this.highlights.setLayer('cadrat-selection', spans, true);
  }

  private handlePointerDown(e: PointerEvent): void {
    const el = this.findEditable(e.target);
    if (!el?.dataset.blockId) return;
    if (this.virtualSel) {
      this.virtualSel = null;
      this.paintVirtualSelection();
    }
    const pt = caretPointFromEvent(e.clientX, e.clientY);
    const offset = pt && el.contains(pt.node) ? getDomOffsetInContainer(el, pt.node, pt.offset) : 0;
    this.dragAnchor = { blockId: el.dataset.blockId, offset };
    this.isDragging = true;
  }

  private handlePointerMove(e: PointerEvent): void {
    if (!this.isDragging || !this.dragAnchor) return;
    if ((e.buttons & 1) === 0) {
      this.isDragging = false;
      return;
    }
    const el = this.findEditable(document.elementFromPoint(e.clientX, e.clientY));
    if (!el?.dataset.blockId) return;
    const focusBlockId = el.dataset.blockId;
    if (focusBlockId === this.dragAnchor.blockId && !this.virtualSel) return;

    const pt = caretPointFromEvent(e.clientX, e.clientY);
    const offset =
      pt && el.contains(pt.node)
        ? getDomOffsetInContainer(el, pt.node, pt.offset)
        : this.editor.store.getText(focusBlockId).length;
    this.virtualSel = { anchor: this.dragAnchor, focus: { blockId: focusBlockId, offset } };
    e.preventDefault();
    this.paintVirtualSelection();
  }

  private handlePointerUp(): void {
    this.isDragging = false;
  }

  private handleCompositionStart(e: CompositionEvent): void {
    const el = this.findEditable(e.target);
    if (!el?.dataset.blockId) return;
    const blockId = el.dataset.blockId;
    this.composingBlockId = blockId;
    const sel = window.getSelection();
    const offset =
      sel && sel.focusNode && el.contains(sel.focusNode)
        ? getDomOffsetInContainer(el, sel.focusNode, sel.focusOffset)
        : 0;
    this.compositionAnchor = this.editor.store.createAnchor(blockId, offset, 1);
  }

  private handleCompositionEnd(e: CompositionEvent): void {
    const el = this.findEditable(e.target);
    const blockId = el?.dataset.blockId ?? this.composingBlockId;
    const anchor = this.compositionAnchor;
    this.composingBlockId = null;
    this.compositionAnchor = null;
    if (!blockId) return;

    const committed = e.data ?? '';
    const resolvedOffset = anchor ? (this.editor.store.resolveAnchor(anchor)?.offset ?? 0) : 0;

    // Force DOM reconciliation for the composing block to discard any browser-side
    // composition artifacts (e.g., Firefox inserting NBSP or stray text nodes).
    const mounted = this.mounted.get(blockId);
    if (mounted) mounted.lastRunsKey = '';

    let target = { blockId, offset: resolvedOffset };
    if (committed.length > 0) {
      target = this.editor.insertText(blockId, resolvedOffset, resolvedOffset, committed);
    }
    this.reconcile();
    this.focusBlock(target.blockId, target.offset);
  }

  private handlePaste(e: ClipboardEvent): void {
    const el = this.findEditable(e.target);
    if (!el?.dataset.blockId) return;
    const blockId = el.dataset.blockId;
    const html = e.clipboardData?.getData('text/html') ?? '';
    const plain = e.clipboardData?.getData('text/plain') ?? '';
    if (!html && !plain) return;

    e.preventDefault();
    const sel = this.getSelection();
    const start = sel?.blockId === blockId ? sel.start : 0;
    const end = sel?.blockId === blockId ? sel.end : 0;

    const parsed = html
      ? parseClipboardHtml(html)
      : plain.includes('\n') || PLAIN_MD_PASTE_RE.test(plain)
        ? parseMarkdownToBlocks(plain)
        : [{ type: 'paragraph' as const, attrs: {}, runs: [{ text: plain }], text: plain }];

    if (parsed.length === 0) return;
    const res = insertParsedBlocks(this.editor.store, blockId, start, end, parsed, 'paste');
    this.focusBlock(res.caretBlockId, res.caretOffset);
  }

  private handleBeforeInput(e: InputEvent): void {
    if (e.isComposing || this.composingBlockId) return;
    const el = this.findEditable(e.target);
    if (!el?.dataset.blockId) return;
    const blockId = el.dataset.blockId;

    if (this.virtualSel) {
      e.preventDefault();
      if (e.inputType === 'insertText' && e.data) {
        const norm = this.normalizeVirtual(this.virtualSel);
        if (norm) {
          const res = this.editor.deleteCrossBlockRange(
            norm.start.blockId,
            norm.start.offset,
            norm.end.blockId,
            norm.end.offset,
            e.data,
          );
          this.virtualSel = null;
          this.paintVirtualSelection();
          this.focusBlock(res.caret.blockId, res.caret.offset);
        }
      } else if (e.inputType.startsWith('deleteContent')) {
        this.deleteCurrentVirtualSelection();
      }
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const s = getDomOffsetInContainer(el, range.startContainer, range.startOffset);
    const en = getDomOffsetInContainer(el, range.endContainer, range.endOffset);
    const start = Math.min(s, en);
    const end = Math.max(s, en);

    if (e.inputType === 'insertText' && e.data !== null) {
      e.preventDefault();
      const target = this.editor.insertText(blockId, start, end, e.data);
      this.focusBlock(target.blockId, target.offset);
    } else if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      const target = this.editor.splitBlock(blockId, start, end);
      this.focusBlock(target.blockId, target.offset);
    } else if (e.inputType === 'deleteContentBackward') {
      e.preventDefault();
      const target = this.editor.deleteBackward(blockId, start, end);
      this.focusBlock(target.blockId, target.offset);
    } else if (e.inputType === 'deleteContentForward') {
      e.preventDefault();
      const target = this.editor.deleteForward(blockId, start, end);
      this.focusBlock(target.blockId, target.offset);
    } else if (e.inputType === 'insertFromPaste') {
      e.preventDefault();
      const html = e.dataTransfer?.getData('text/html') ?? '';
      const plain = e.dataTransfer?.getData('text/plain') ?? e.data ?? '';
      const parsed = html
        ? parseClipboardHtml(html)
        : plain
          ? [{ type: 'paragraph' as const, attrs: {}, runs: [{ text: plain }], text: plain }]
          : [];
      if (parsed.length > 0) {
        const res = insertParsedBlocks(this.editor.store, blockId, start, end, parsed, 'paste');
        this.focusBlock(res.caretBlockId, res.caretOffset);
      }
    }
  }

  private handleKeyDown(e: KeyboardEvent): void {
    // Let table cell and divider handlers manage their own keys.
    if (
      e.target instanceof HTMLElement &&
      (e.target.closest('.cadrat-table-cell-editor') || e.target.closest('.cadrat-divider-box'))
    ) {
      return;
    }

    // Tab / Escape shortcut for ready inline_ghost proposal
    if (this.proposalStore && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      const ghost = this.proposalStore
        .list()
        .find((p) => p.kind === 'inline_ghost' && p.status === 'ready');
      if (ghost && e.key === 'Tab') {
        e.preventDefault();
        this.proposalStore.accept(ghost.id);
        return;
      }
      if (ghost && e.key === 'Escape') {
        e.preventDefault();
        this.proposalStore.reject(ghost.id);
        return;
      }
    }

    if (e.key === 'Escape' && this.virtualSel) {
      e.preventDefault();
      this.virtualSel = null;
      this.paintVirtualSelection();
      return;
    }

    const activeEl = this.findEditable(e.target);
    const activeBlockId = activeEl?.dataset.blockId ?? null;
    const activeBlock = activeBlockId ? this.editor.getBlock(activeBlockId) : null;
    const mod = e.metaKey || e.ctrlKey;

    // Special Enter handling for Shift+Enter hard break and code/math multiline editing.
    // Plain Enter in normal blocks stays handled by beforeinput to preserve cross-engine parity.
    if (
      e.key === 'Enter' &&
      !e.isComposing &&
      !this.composingBlockId &&
      activeBlockId &&
      activeBlock
    ) {
      const sel = this.getSelection();
      const start = sel?.blockId === activeBlockId ? sel.start : 0;
      const end = sel?.blockId === activeBlockId ? sel.end : 0;

      if (e.shiftKey && !mod) {
        e.preventDefault();
        const target = this.editor.insertHardBreak(activeBlockId, start, end);
        this.focusBlock(target.blockId, target.offset);
        return;
      }

      if (activeBlock.type === 'code' || activeBlock.type === 'math') {
        e.preventDefault();
        if (mod) {
          const nextId = this.editor.insertBlockAfter(activeBlockId, { type: 'paragraph' });
          this.focusBlock(nextId, 0);
          return;
        }
        if (start === end && start === activeBlock.length && activeBlock.text.endsWith('\n')) {
          this.editor.store.deleteText(activeBlockId, activeBlock.length - 1, 1, false, 'exit-code');
          const nextId = this.editor.store.createBlock('', {
            type: 'paragraph',
            parentId: activeBlock.parentId,
            index: activeBlock.index + 1,
            commit: false,
            origin: 'exit-code',
          });
          this.editor.store.commit('exit-code');
          this.focusBlock(nextId, 0);
          return;
        }
        const target = this.editor.insertHardBreak(activeBlockId, start, end);
        this.focusBlock(target.blockId, target.offset);
        return;
      }
    }

    // Tab / Shift+Tab for indentation or 2-space indent inside code/math
    if (
      e.key === 'Tab' &&
      !mod &&
      !e.altKey &&
      !e.isComposing &&
      !this.composingBlockId &&
      activeBlockId &&
      activeBlock
    ) {
      e.preventDefault();
      const sel = this.getSelection();
      const start = sel?.blockId === activeBlockId ? sel.start : 0;
      const end = sel?.blockId === activeBlockId ? sel.end : 0;
      if (activeBlock.type === 'code' || activeBlock.type === 'math') {
        const target = this.editor.insertText(activeBlockId, start, end, '  ');
        this.focusBlock(target.blockId, target.offset);
        return;
      }
      if (e.shiftKey) {
        if (this.editor.outdentBlock(activeBlockId)) {
          this.focusBlock(activeBlockId, start);
        }
      } else if (this.editor.indentBlock(activeBlockId)) {
        this.focusBlock(activeBlockId, start);
      }
      return;
    }

    if (mod) {
      const k = e.key.toLowerCase();
      if (e.altKey && k >= '1' && k <= '6') {
        const sel = this.getSelection();
        if (sel) {
          e.preventDefault();
          this.editor.setHeading(sel.blockId, Number(k) as HeadingLevel);
          this.focusBlock(sel.blockId, sel.start);
          return;
        }
      }
      if (e.altKey && k === '0') {
        const sel = this.getSelection();
        if (sel) {
          e.preventDefault();
          this.editor.setBlockType(sel.blockId, 'paragraph', {});
          this.focusBlock(sel.blockId, sel.start);
          return;
        }
      }
      if (k === 'b') {
        e.preventDefault();
        this.toggleMarkOnSelection('bold');
        return;
      }
      if (k === 'i') {
        e.preventDefault();
        this.toggleMarkOnSelection('italic');
        return;
      }
      if (k === 'u') {
        e.preventDefault();
        this.toggleMarkOnSelection('underline');
        return;
      }
      if (k === 'e') {
        e.preventDefault();
        this.toggleMarkOnSelection('code');
        return;
      }
      if (e.shiftKey && (k === 's' || k === 'x')) {
        e.preventDefault();
        this.toggleMarkOnSelection('strike');
        return;
      }
      if (e.shiftKey && k === 'h') {
        e.preventDefault();
        this.toggleMarkOnSelection('highlight');
        return;
      }
      if (k === ',') {
        e.preventDefault();
        this.toggleMarkOnSelection('subscript');
        return;
      }
      if (k === '.') {
        e.preventDefault();
        this.toggleMarkOnSelection('superscript');
        return;
      }
      if (k === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          this.editor.redo();
        } else {
          this.editor.undo();
        }
        this.virtualSel = null;
        this.paintVirtualSelection();
        return;
      }
      if (k === 'y') {
        e.preventDefault();
        this.editor.redo();
        return;
      }
    }

    if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const blocks = this.editor.getBlocks();
      if (blocks.length === 0) return;

      if (!this.virtualSel) {
        const sel = this.getSelection();
        if (!sel) return;
        const idx = blocks.findIndex((b) => b.id === sel.blockId);
        const nextIdx =
          e.key === 'ArrowDown' ? Math.min(blocks.length - 1, idx + 1) : Math.max(0, idx - 1);
        if (nextIdx !== idx) {
          e.preventDefault();
          this.virtualSel = {
            anchor: { blockId: sel.blockId, offset: sel.end },
            focus: {
              blockId: blocks[nextIdx]!.id,
              offset: Math.min(blocks[nextIdx]!.length, sel.end),
            },
          };
          this.paintVirtualSelection();
        }
      } else {
        e.preventDefault();
        const fIdx = blocks.findIndex((b) => b.id === this.virtualSel!.focus.blockId);
        const nextIdx =
          e.key === 'ArrowDown' ? Math.min(blocks.length - 1, fIdx + 1) : Math.max(0, fIdx - 1);
        this.virtualSel = {
          anchor: this.virtualSel.anchor,
          focus: {
            blockId: blocks[nextIdx]!.id,
            offset: Math.min(blocks[nextIdx]!.length, this.virtualSel.focus.offset),
          },
        };
        this.paintVirtualSelection();
      }
      return;
    }

    if (this.virtualSel && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      this.deleteCurrentVirtualSelection();
    }
  }

  private handleCopy(e: ClipboardEvent): void {
    if (!this.virtualSel) return;
    const text = this.getVirtualSelectionText();
    if (!text) return;
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
  }
}

function collectTextNodesFromEl(el: HTMLElement) {
  const entries: { node: Text; start: number; end: number }[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let cursor = 0;
  let cur = walker.nextNode();
  while (cur) {
    const tn = cur as Text;
    if (tn.data.length > 0) {
      entries.push({ node: tn, start: cursor, end: cursor + tn.data.length });
      cursor += tn.data.length;
    }
    cur = walker.nextNode();
  }
  return entries;
}

function resolveOffsetPoint(
  entries: { node: Text; start: number; end: number }[],
  offset: number,
  preferEnd = false,
): { node: Text; offset: number } | null {
  if (entries.length === 0) return null;
  const clamped = Math.max(0, offset);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (preferEnd ? clamped <= e.end : clamped < e.end || i === entries.length - 1) {
      return {
        node: e.node,
        offset: Math.max(0, Math.min(e.node.data.length, clamped - e.start)),
      };
    }
  }
  const last = entries[entries.length - 1]!;
  return { node: last.node, offset: last.node.data.length };
}
