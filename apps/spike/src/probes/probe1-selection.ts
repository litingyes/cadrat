import type { TreeID } from 'loro-crdt';
import {
  HighlightRegistryManager,
  buildStaticRangesForBlock,
  collectTextNodes,
  getDomOffsetInContainer,
  setCaretInContainer,
} from '../core/highlight-registry';
import { LoroDocModel } from '../core/loro-doc-model';
import { PROBE1_SEED_BLOCKS } from '../core/sample-fiction';

const ENTITY_TERMS = ['林渊', '苏晚照', '顾沉舟', '青玉佩'];

interface BlockPoint {
  blockId: TreeID;
  offset: number;
}

export interface Probe1Api {
  getBlocks: () => { blockId: string; text: string; type: string }[];
  getVirtualSelection: () => { active: boolean; text: string; startBlockIdx: number; endBlockIdx: number } | null;
  selectCrossBlock: (startIdx: number, startOff: number, endIdx: number, endOff: number) => void;
  deleteCurrentSelection: () => boolean;
  undo: () => boolean;
  splitBlock: (blockIdx: number, offset: number) => void;
  getSelectionMutationCount: () => number;
  resetSelectionMutationCount: () => void;
  reset: () => void;
}

function renderRichInline(container: HTMLElement, text: string, isHeading: boolean): void {
  const frag = document.createDocumentFragment();
  if (isHeading || text.length === 0) {
    frag.append(document.createTextNode(text));
    container.replaceChildren(frag);
    return;
  }

  let cursor = 0;
  const pattern = new RegExp(`(${ENTITY_TERMS.join('|')})`, 'g');
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) {
      frag.append(document.createTextNode(text.slice(cursor, match.index)));
    }
    const term = match[1]!;
    if (term === '青玉佩') {
      const strong = document.createElement('strong');
      strong.dataset.prop = term;
      strong.textContent = term;
      frag.append(strong);
    } else {
      const span = document.createElement('span');
      span.className = 'entity-tag';
      span.dataset.entity = term;
      span.textContent = term;
      frag.append(span);
    }
    cursor = match.index + term.length;
  }
  if (cursor < text.length) {
    frag.append(document.createTextNode(text.slice(cursor)));
  }
  container.replaceChildren(frag);
}

function caretPointFromEvent(clientX: number, clientY: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

export function mountProbe1(container: HTMLElement): Probe1Api {
  const model = new LoroDocModel({ peerId: 1n });
  const registry = new HighlightRegistryManager();

  let blockEls = new Map<TreeID, HTMLElement>();
  let isDragging = false;
  let dragAnchor: BlockPoint | null = null;
  let virtualSel: { anchor: BlockPoint; focus: BlockPoint } | null = null;
  let composingBlockId: TreeID | null = null;
  let lastCopiedText = '';
  let selectionMutationCount = 0;
  let trackingSelectionMutations = true;

  const seed = () => {
    for (const b of model.getBlocks()) {
      model.deleteBlock(b.blockId, false);
    }
    for (const item of PROBE1_SEED_BLOCKS) {
      model.createBlock(item.text, item.type, { commit: false });
    }
    model.commit('seed');
  };
  seed();

  container.innerHTML = `
    <div class="probe-card">
      <h2>Probe 1：跨块混合选区引擎（plaintext-only + CSS Custom Highlight API）</h2>
      <p class="lead">
        每个块都是独立的 <code>contenteditable="plaintext-only"</code>（含内联实体 <code>&lt;span&gt;</code> 与 <code>&lt;strong&gt;</code>）。
        在单块内保留浏览器原生光标与输入法；一旦鼠标跨块拖选或 <code>Shift+↑/↓</code> 越界，立即切换至虚拟选区并用 <code>CSS.highlights</code> 零 DOM 侵入渲染。
      </p>
      <div class="toolbar">
        <button class="btn primary" id="p1-demo-select">模拟跨块选区 (Block 1→4)</button>
        <button class="btn" id="p1-delete-sel">删除当前跨块选区</button>
        <button class="btn" id="p1-undo">Undo</button>
        <button class="btn" id="p1-reset">重置示例</button>
      </div>
      <div id="p1-surface" class="editor-surface" aria-label="Cross-block editor surface"></div>
      <div class="metrics-grid">
        <div class="metric-box"><div class="metric-label">Blocks</div><div class="metric-value" id="p1-m-blocks">0</div></div>
        <div class="metric-box"><div class="metric-label">Selection Mode</div><div class="metric-value" id="p1-m-mode">native</div></div>
        <div class="metric-box"><div class="metric-label">Highlight Mutations</div><div class="metric-value ok" id="p1-m-mut">0</div></div>
        <div class="metric-box"><div class="metric-label">Last Copied Chars</div><div class="metric-value" id="p1-m-copy">0</div></div>
      </div>
    </div>
  `;

  const surface = container.querySelector<HTMLElement>('#p1-surface')!;
  const mBlocks = container.querySelector<HTMLElement>('#p1-m-blocks')!;
  const mMode = container.querySelector<HTMLElement>('#p1-m-mode')!;
  const mMut = container.querySelector<HTMLElement>('#p1-m-mut')!;
  const mCopy = container.querySelector<HTMLElement>('#p1-m-copy')!;

  const observer = new MutationObserver((records) => {
    if (trackingSelectionMutations) {
      selectionMutationCount += records.length;
      mMut.textContent = String(selectionMutationCount);
      mMut.className = `metric-value ${selectionMutationCount === 0 ? 'ok' : 'err'}`;
    }
  });
  observer.observe(surface, { childList: true, subtree: true, characterData: true });

  const normalizeVirtual = (sel: { anchor: BlockPoint; focus: BlockPoint }) => {
    const blocks = model.getBlocks();
    let iA = blocks.findIndex((b) => b.blockId === sel.anchor.blockId);
    let iB = blocks.findIndex((b) => b.blockId === sel.focus.blockId);
    if (iA === -1 || iB === -1) return null;
    let start = sel.anchor;
    let end = sel.focus;
    if (iA > iB || (iA === iB && start.offset > end.offset)) {
      [iA, iB] = [iB, iA];
      [start, end] = [end, start];
    }
    return { blocks, startIdx: iA, endIdx: iB, start, end };
  };

  const getVirtualText = (): string => {
    if (!virtualSel) return '';
    const norm = normalizeVirtual(virtualSel);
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
  };

  const paintVirtualSelection = () => {
    if (!virtualSel) {
      registry.clearLayer('cadrat-selection');
      surface.classList.remove('virtual-selecting');
      mMode.textContent = 'native';
      return;
    }

    const norm = normalizeVirtual(virtualSel);
    if (!norm) {
      virtualSel = null;
      registry.clearLayer('cadrat-selection');
      mMode.textContent = 'native';
      return;
    }

    const ranges: StaticRange[] = [];
    for (let i = norm.startIdx; i <= norm.endIdx; i++) {
      const blk = norm.blocks[i]!;
      const el = blockEls.get(blk.blockId);
      if (!el) continue;
      const entries = collectTextNodes(el);
      const s = i === norm.startIdx ? norm.start.offset : 0;
      const e = i === norm.endIdx ? norm.end.offset : blk.length;
      ranges.push(...buildStaticRangesForBlock(entries, s, e));
    }

    window.getSelection()?.removeAllRanges();
    surface.classList.add('virtual-selecting');
    registry.setLayerRanges('cadrat-selection', ranges);
    mMode.textContent = `virtual (${norm.endIdx - norm.startIdx + 1} blocks)`;
  };

  const renderBlocks = (focusBlockId?: TreeID, focusOffset?: number) => {
    trackingSelectionMutations = false;
    const blocks = model.getBlocks();
    blockEls = new Map();
    const frag = document.createDocumentFragment();

    for (const blk of blocks) {
      const row = document.createElement('div');
      row.className = 'block-row';

      const anchor = document.createElement('span');
      anchor.className = 'block-anchor';
      anchor.textContent = `b:${blk.shortId}`;

      const editable = document.createElement('div');
      editable.className = 'block-editable';
      editable.setAttribute('contenteditable', 'plaintext-only');
      editable.setAttribute('spellcheck', 'false');
      editable.dataset.blockId = blk.blockId;
      editable.dataset.type = blk.type;
      renderRichInline(editable, blk.text, blk.type === 'heading');

      row.append(anchor, editable);
      frag.append(row);
      blockEls.set(blk.blockId, editable);
    }

    surface.replaceChildren(frag);
    // Flush intentional reconciliation mutations before re-enabling tracking.
    observer.takeRecords();
    trackingSelectionMutations = true;
    mBlocks.textContent = String(blocks.length);

    if (focusBlockId && focusOffset !== undefined) {
      const el = blockEls.get(focusBlockId);
      if (el) {
        el.focus();
        setCaretInContainer(el, focusOffset);
      }
    }
    paintVirtualSelection();
  };

  const findBlockEl = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Node)) return null;
    const el = target instanceof HTMLElement ? target : target.parentElement;
    return el?.closest<HTMLElement>('.block-editable') ?? null;
  };

  const currentNativePoint = (): BlockPoint | null => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const node = sel.focusNode;
    if (!node) return null;
    const el = findBlockEl(node);
    if (!el || !el.dataset.blockId) return null;
    return {
      blockId: el.dataset.blockId as TreeID,
      offset: getDomOffsetInContainer(el, node, sel.focusOffset),
    };
  };

  const deleteCurrentSelection = (): boolean => {
    if (!virtualSel) return false;
    const norm = normalizeVirtual(virtualSel);
    if (!norm) return false;
    const res = model.deleteCrossBlockRange(
      norm.start.blockId,
      norm.start.offset,
      norm.end.blockId,
      norm.end.offset,
    );
    virtualSel = null;
    renderBlocks(res.caretBlockId, res.caretOffset);
    return true;
  };

  surface.addEventListener('pointerdown', (e) => {
    const el = findBlockEl(e.target);
    if (!el || !el.dataset.blockId) return;
    if (virtualSel) {
      virtualSel = null;
      paintVirtualSelection();
    }
    const pt = caretPointFromEvent(e.clientX, e.clientY);
    const offset = pt && el.contains(pt.node) ? getDomOffsetInContainer(el, pt.node, pt.offset) : 0;
    dragAnchor = { blockId: el.dataset.blockId as TreeID, offset };
    isDragging = true;
  });

  window.addEventListener('pointermove', (e) => {
    if (!isDragging || !dragAnchor) return;
    if ((e.buttons & 1) === 0) {
      isDragging = false;
      return;
    }
    const targetEl = findBlockEl(document.elementFromPoint(e.clientX, e.clientY));
    if (!targetEl || !targetEl.dataset.blockId) return;
    const focusBlockId = targetEl.dataset.blockId as TreeID;
    if (focusBlockId === dragAnchor.blockId && !virtualSel) return;

    const pt = caretPointFromEvent(e.clientX, e.clientY);
    const offset =
      pt && targetEl.contains(pt.node)
        ? getDomOffsetInContainer(targetEl, pt.node, pt.offset)
        : model.getText(focusBlockId).length;
    virtualSel = { anchor: dragAnchor, focus: { blockId: focusBlockId, offset } };
    e.preventDefault();
    paintVirtualSelection();
  });

  window.addEventListener('pointerup', () => {
    isDragging = false;
  });

  surface.addEventListener('compositionstart', (e) => {
    const el = findBlockEl(e.target);
    composingBlockId = (el?.dataset.blockId as TreeID) ?? null;
  });

  surface.addEventListener('compositionend', (e) => {
    const el = findBlockEl(e.target);
    const blockId = (el?.dataset.blockId as TreeID) ?? composingBlockId;
    composingBlockId = null;
    if (!el || !blockId) return;
    const fullText = el.textContent ?? '';
    const sel = window.getSelection();
    const caret =
      sel && sel.focusNode && el.contains(sel.focusNode)
        ? getDomOffsetInContainer(el, sel.focusNode, sel.focusOffset)
        : fullText.length;
    model.replaceRange(blockId, 0, model.getText(blockId).length, fullText, true, 'ime-end');
    renderBlocks(blockId, caret);
  });

  surface.addEventListener('beforeinput', (e) => {
    if (e.isComposing || composingBlockId) return;
    const el = findBlockEl(e.target);
    if (!el || !el.dataset.blockId) return;
    const blockId = el.dataset.blockId as TreeID;

    if (virtualSel) {
      e.preventDefault();
      if (e.inputType === 'insertText' && e.data) {
        const norm = normalizeVirtual(virtualSel);
        if (norm) {
          const res = model.deleteCrossBlockRange(
            norm.start.blockId,
            norm.start.offset,
            norm.end.blockId,
            norm.end.offset,
            e.data,
          );
          virtualSel = null;
          renderBlocks(res.caretBlockId, res.caretOffset);
        }
      } else if (e.inputType.startsWith('deleteContent')) {
        deleteCurrentSelection();
      }
      return;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const start = getDomOffsetInContainer(el, range.startContainer, range.startOffset);
    const end = getDomOffsetInContainer(el, range.endContainer, range.endOffset);
    const s = Math.min(start, end);
    const en = Math.max(start, end);

    if (e.inputType === 'insertText' && e.data !== null) {
      e.preventDefault();
      model.replaceRange(blockId, s, en, e.data, true, 'typing');
      renderBlocks(blockId, s + e.data.length);
    } else if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      if (en > s) {
        model.replaceRange(blockId, s, en, '', false);
      }
      const { newBlockId, caretOffset } = model.splitBlock(blockId, s);
      renderBlocks(newBlockId, caretOffset);
    } else if (e.inputType === 'deleteContentBackward') {
      e.preventDefault();
      if (en > s) {
        model.replaceRange(blockId, s, en, '', true, 'delete');
        renderBlocks(blockId, s);
      } else if (s > 0) {
        model.deleteText(blockId, s - 1, 1, true, 'backspace');
        renderBlocks(blockId, s - 1);
      } else {
        const blocks = model.getBlocks();
        const idx = blocks.findIndex((b) => b.blockId === blockId);
        if (idx > 0) {
          const prev = blocks[idx - 1]!;
          const res = model.deleteCrossBlockRange(prev.blockId, prev.length, blockId, 0);
          renderBlocks(res.caretBlockId, res.caretOffset);
        }
      }
    } else if (e.inputType === 'deleteContentForward') {
      e.preventDefault();
      if (en > s) {
        model.replaceRange(blockId, s, en, '', true, 'delete');
        renderBlocks(blockId, s);
      } else {
        model.deleteText(blockId, s, 1, true, 'delete');
        renderBlocks(blockId, s);
      }
    } else if (e.inputType === 'insertFromPaste') {
      e.preventDefault();
      const text = e.dataTransfer?.getData('text/plain') ?? e.data ?? '';
      if (text) {
        model.replaceRange(blockId, s, en, text, true, 'paste');
        renderBlocks(blockId, s + text.length);
      }
    }
  });

  surface.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && virtualSel) {
      e.preventDefault();
      virtualSel = null;
      paintVirtualSelection();
      return;
    }

    if (e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const blocks = model.getBlocks();
      if (blocks.length === 0) return;

      if (!virtualSel) {
        const pt = currentNativePoint();
        if (!pt) return;
        const idx = blocks.findIndex((b) => b.blockId === pt.blockId);
        const nextIdx = e.key === 'ArrowDown' ? Math.min(blocks.length - 1, idx + 1) : Math.max(0, idx - 1);
        if (nextIdx !== idx) {
          e.preventDefault();
          virtualSel = {
            anchor: pt,
            focus: {
              blockId: blocks[nextIdx]!.blockId,
              offset: Math.min(blocks[nextIdx]!.length, pt.offset),
            },
          };
          paintVirtualSelection();
        }
      } else {
        e.preventDefault();
        const fIdx = blocks.findIndex((b) => b.blockId === virtualSel!.focus.blockId);
        const nextIdx = e.key === 'ArrowDown' ? Math.min(blocks.length - 1, fIdx + 1) : Math.max(0, fIdx - 1);
        virtualSel = {
          anchor: virtualSel.anchor,
          focus: {
            blockId: blocks[nextIdx]!.blockId,
            offset: Math.min(blocks[nextIdx]!.length, virtualSel.focus.offset),
          },
        };
        paintVirtualSelection();
      }
      return;
    }

    if (virtualSel && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      deleteCurrentSelection();
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) {
        model.redo();
      } else {
        model.undo();
      }
      virtualSel = null;
      renderBlocks();
    }
  });

  document.addEventListener('copy', (e) => {
    if (!virtualSel) return;
    const text = getVirtualText();
    if (!text) return;
    lastCopiedText = text;
    mCopy.textContent = String(text.length);
    e.clipboardData?.setData('text/plain', text);
    e.preventDefault();
  });

  const api: Probe1Api = {
    getBlocks: () => model.getBlocks().map((b) => ({ blockId: b.blockId, text: b.text, type: b.type })),
    getVirtualSelection: () => {
      if (!virtualSel) return null;
      const norm = normalizeVirtual(virtualSel);
      if (!norm) return null;
      return {
        active: true,
        text: getVirtualText(),
        startBlockIdx: norm.startIdx,
        endBlockIdx: norm.endIdx,
      };
    },
    selectCrossBlock: (startIdx, startOff, endIdx, endOff) => {
      const blocks = model.getBlocks();
      const s = blocks[startIdx];
      const e = blocks[endIdx];
      if (!s || !e) return;
      virtualSel = {
        anchor: { blockId: s.blockId, offset: startOff },
        focus: { blockId: e.blockId, offset: endOff },
      };
      paintVirtualSelection();
    },
    deleteCurrentSelection,
    undo: () => {
      const ok = model.undo();
      virtualSel = null;
      renderBlocks();
      return ok;
    },
    splitBlock: (blockIdx, offset) => {
      const blk = model.getBlocks()[blockIdx];
      if (!blk) return;
      const { newBlockId, caretOffset } = model.splitBlock(blk.blockId, offset);
      renderBlocks(newBlockId, caretOffset);
    },
    getSelectionMutationCount: () => {
      const pending = observer.takeRecords();
      if (trackingSelectionMutations && pending.length > 0) {
        selectionMutationCount += pending.length;
        mMut.textContent = String(selectionMutationCount);
        mMut.className = `metric-value ${selectionMutationCount === 0 ? 'ok' : 'err'}`;
      }
      return selectionMutationCount;
    },
    resetSelectionMutationCount: () => {
      observer.takeRecords();
      selectionMutationCount = 0;
      mMut.textContent = '0';
      mMut.className = 'metric-value ok';
    },
    reset: () => {
      virtualSel = null;
      lastCopiedText = '';
      mCopy.textContent = '0';
      seed();
      api.resetSelectionMutationCount();
      renderBlocks();
    },
  };

  container.querySelector('#p1-demo-select')!.addEventListener('click', () => {
    api.selectCrossBlock(1, 5, 4, 8);
  });
  container.querySelector('#p1-delete-sel')!.addEventListener('click', () => {
    api.deleteCurrentSelection();
  });
  container.querySelector('#p1-undo')!.addEventListener('click', () => {
    api.undo();
  });
  container.querySelector('#p1-reset')!.addEventListener('click', () => {
    api.reset();
  });

  renderBlocks();
  // Keep reference accessible for debugging if needed
  void lastCopiedText;
  return api;
}
