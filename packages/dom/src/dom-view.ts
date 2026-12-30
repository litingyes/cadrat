import type { CadratProposalStore, Proposal } from '@cadrat/ai';
import type {
  AnchorToken,
  BlockId,
  BlockNode,
  CadratEditor,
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
  lastRunsKey: string;
  lastTypeKey: string;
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

export class CadratDomView {
  readonly surface: HTMLElement;
  readonly highlights: HighlightLayerManager;

  private readonly mounted = new Map<BlockId, MountedBlock>();
  private readonly eagerBlockCount: number;
  private readonly showAnchorLabels: boolean;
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

  toggleMarkOnSelection(mark: 'bold' | 'italic' | 'code'): boolean {
    const sel = this.getSelection();
    if (!sel || sel.end <= sel.start) return false;
    const result = this.editor.toggleMark(sel.blockId, sel.start, sel.end, mark);
    this.setSelection(sel.blockId, sel.start, sel.end);
    return result;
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

  private reconcile(): void {
    const blocks = this.editor.getBlocks();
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

    let orderedCounter = 0;
    let domIndex = 0;
    const measureIds: BlockId[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i]!;
      if (block.type === 'ordered') {
        orderedCounter++;
      } else {
        orderedCounter = 0;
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
      if (block.type === 'heading') {
        entry.editable.dataset.level = String(block.attrs.level ?? 1);
      } else {
        delete entry.editable.dataset.level;
      }
      entry.editable.dataset.type = block.type;

      const typeKey = `${block.type}:${JSON.stringify(block.attrs)}:${orderedCounter}:${this.showAnchorLabels ? block.shortId : ''}`;
      if (entry.lastTypeKey !== typeKey) {
        this.updateMarker(entry.marker, block, orderedCounter);
        this.updateCustomChrome(entry.row, block);
        entry.lastTypeKey = typeKey;
        needsMeasure = true;
      }

      // IME Isolation Sandbox: never mutate DOM of actively composing block.
      if (this.composingBlockId !== block.id) {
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
    return { row, marker, editable, lastRunsKey: '', lastTypeKey: '' };
  }

  private updateMarker(marker: HTMLElement, block: BlockNode, orderedNum: number): void {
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
      dot.textContent = '•';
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
    } else if (block.type === 'callout') {
      const badge = document.createElement('span');
      badge.className = 'cadrat-callout-badge';
      badge.textContent = block.attrs.tone === 'warning' ? '!' : 'i';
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
      : plain.includes('\n') || /^(#{1,3} |[-*] |\d+\. |> )/.test(plain)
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

    const mod = e.metaKey || e.ctrlKey;
    if (mod) {
      const k = e.key.toLowerCase();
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
      if (k === 'e') {
        e.preventDefault();
        this.toggleMarkOnSelection('code');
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
