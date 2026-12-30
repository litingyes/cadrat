import type { Cursor, TreeID } from 'loro-crdt';
import { getDomOffsetInContainer, setCaretInContainer } from '../core/highlight-registry';
import { LoroDocModel } from '../core/loro-doc-model';

export interface Probe2RunResult {
  composingBlockDomMutationsDuringIme: number;
  deferredDomReconciles: number;
  remoteEditsAppliedDuringIme: number;
  expectedText: string;
  localText: string;
  remoteText: string;
  exactMatch: boolean;
  caretOffsetAfterCommit: number;
}

export interface Probe2Api {
  runAutomatedImeStress: () => Promise<Probe2RunResult>;
  getLocalText: () => string;
  getRemoteText: () => string;
  reset: () => void;
}

export function mountProbe2(container: HTMLElement): Probe2Api {
  const localDoc = new LoroDocModel({ peerId: 1n });
  const remoteDoc = new LoroDocModel({ peerId: 2n });

  const initialText = '林渊站在破庙门前，夜风吹动他的衣袂。';
  let activeBlockId: TreeID = localDoc.createBlock(initialText, 'paragraph').blockId;
  remoteDoc.importUpdate(localDoc.exportSnapshot());

  let isComposing = false;
  let composingBlockId: TreeID | null = null;
  let savedCursor: Cursor | null = null;
  let deferredDomReconciles = 0;
  let imeDomMutations = 0;
  let watchingImeBlock = false;
  let lastCaretAfterCommit = 0;

  container.innerHTML = `
    <div class="probe-card">
      <h2>Probe 2：CJK IME 隔离舱 + 并发 Loro CRDT 写入</h2>
      <p class="lead">
        在中文拼音组字期间（<code>compositionstart</code> → <code>compositionend</code>），保存 Loro <code>Cursor</code> 相对锚点并冻结组字块 DOM。
        远端并发写入照常 <code>import()</code> 进入本地 CRDT，等落字后按偏移后的 <code>Cursor</code> 精准插入并完成对账。
      </p>
      <div class="toolbar">
        <button class="btn primary" id="p2-run">运行自动化 IME 并发压测</button>
        <button class="btn" id="p2-remote-prefix">远端前插「【前】」</button>
        <button class="btn" id="p2-remote-suffix">远端后插「【后】」</button>
        <button class="btn" id="p2-reset">重置</button>
      </div>
      <div class="two-col">
        <div class="panel-sub">
          <h3>Peer 1（本地编辑 + IME 隔离舱）</h3>
          <div id="p2-local-el" class="block-editable" contenteditable="plaintext-only" spellcheck="false" style="border:1px solid #cbd5e1;padding:10px;border-radius:6px;background:#fff;"></div>
        </div>
        <div class="panel-sub">
          <h3>Peer 2（远端镜像视图）</h3>
          <div id="p2-remote-view" style="padding:10px;border-radius:6px;background:#f8fafc;border:1px solid #cbd5e1;min-height:2.8em;white-space:pre-wrap;"></div>
        </div>
      </div>
      <div class="metrics-grid">
        <div class="metric-box"><div class="metric-label">IME 期间 DOM 变更</div><div class="metric-value ok" id="p2-m-dom">0</div></div>
        <div class="metric-box"><div class="metric-label">延迟对账次数</div><div class="metric-value" id="p2-m-defer">0</div></div>
        <div class="metric-box"><div class="metric-label">两端一致性</div><div class="metric-value ok" id="p2-m-eq">true</div></div>
        <div class="metric-box"><div class="metric-label">落字偏移</div><div class="metric-value" id="p2-m-offset">-</div></div>
      </div>
      <div id="p2-log" class="log-box">准备就绪。可手动切换中文输入法测试，或点击「运行自动化 IME 并发压测」。</div>
    </div>
  `;

  const localEl = container.querySelector<HTMLElement>('#p2-local-el')!;
  const remoteView = container.querySelector<HTMLElement>('#p2-remote-view')!;
  const mDom = container.querySelector<HTMLElement>('#p2-m-dom')!;
  const mDefer = container.querySelector<HTMLElement>('#p2-m-defer')!;
  const mEq = container.querySelector<HTMLElement>('#p2-m-eq')!;
  const mOffset = container.querySelector<HTMLElement>('#p2-m-offset')!;
  const logBox = container.querySelector<HTMLElement>('#p2-log')!;

  const log = (msg: string) => {
    logBox.textContent += `\n${msg}`;
    logBox.scrollTop = logBox.scrollHeight;
  };

  const imeObserver = new MutationObserver((records) => {
    if (watchingImeBlock) {
      imeDomMutations += records.length;
      mDom.textContent = String(imeDomMutations);
      mDom.className = `metric-value ${imeDomMutations === 0 ? 'ok' : 'err'}`;
    }
  });
  imeObserver.observe(localEl, { childList: true, subtree: true, characterData: true });

  const renderRemote = () => {
    remoteView.textContent = remoteDoc.getText(activeBlockId);
  };

  const reconcileLocal = (caretOffset?: number) => {
    const text = localDoc.getText(activeBlockId);
    if (localEl.textContent !== text) {
      localEl.textContent = text;
    }
    if (caretOffset !== undefined) {
      localEl.focus();
      setCaretInContainer(localEl, caretOffset);
    }
    updateEqualityBadge();
  };

  const updateEqualityBadge = () => {
    const eq = localDoc.getText(activeBlockId) === remoteDoc.getText(activeBlockId);
    mEq.textContent = String(eq);
    mEq.className = `metric-value ${eq ? 'ok' : 'err'}`;
  };

  const syncRemoteToLocal = () => {
    const update = remoteDoc.exportUpdate();
    localDoc.importUpdate(update);
    renderRemote();
    if (isComposing && composingBlockId === activeBlockId) {
      deferredDomReconciles++;
      mDefer.textContent = String(deferredDomReconciles);
      return;
    }
    reconcileLocal();
  };

  const syncLocalToRemote = () => {
    remoteDoc.importUpdate(localDoc.exportUpdate());
    renderRemote();
    updateEqualityBadge();
  };

  localEl.addEventListener('compositionstart', () => {
    isComposing = true;
    composingBlockId = activeBlockId;
    const sel = window.getSelection();
    const offset =
      sel && sel.focusNode && localEl.contains(sel.focusNode)
        ? getDomOffsetInContainer(localEl, sel.focusNode, sel.focusOffset)
        : 0;
    savedCursor = localDoc.getCursor(activeBlockId, offset, 1);
    watchingImeBlock = true;
    log(`[IME] compositionstart @ offset=${offset}, cursor pinned.`);
  });

  localEl.addEventListener('compositionend', (e) => {
    watchingImeBlock = false;
    const committed = e.data ?? '';
    const resolvedOffset = savedCursor ? localDoc.resolveCursor(savedCursor).offset : 0;
    isComposing = false;
    composingBlockId = null;
    savedCursor = null;

    if (committed.length > 0) {
      localDoc.insertText(activeBlockId, resolvedOffset, committed, true, 'ime-commit');
    }
    lastCaretAfterCommit = resolvedOffset + committed.length;
    mOffset.textContent = `${resolvedOffset} → ${lastCaretAfterCommit}`;
    reconcileLocal(lastCaretAfterCommit);
    syncLocalToRemote();
    log(`[IME] compositionend data="${committed}" inserted at shifted offset=${resolvedOffset}.`);
  });

  localEl.addEventListener('beforeinput', (e) => {
    if (e.isComposing || isComposing) return;
    if (e.inputType === 'insertText' && e.data !== null) {
      e.preventDefault();
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      const s = getDomOffsetInContainer(localEl, r.startContainer, r.startOffset);
      const en = getDomOffsetInContainer(localEl, r.endContainer, r.endOffset);
      localDoc.replaceRange(activeBlockId, Math.min(s, en), Math.max(s, en), e.data, true, 'typing');
      reconcileLocal(Math.min(s, en) + e.data.length);
      syncLocalToRemote();
    } else if (e.inputType === 'deleteContentBackward') {
      e.preventDefault();
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const r = sel.getRangeAt(0);
      const s = getDomOffsetInContainer(localEl, r.startContainer, r.startOffset);
      const en = getDomOffsetInContainer(localEl, r.endContainer, r.endOffset);
      if (s !== en) {
        localDoc.replaceRange(activeBlockId, Math.min(s, en), Math.max(s, en), '', true, 'delete');
        reconcileLocal(Math.min(s, en));
      } else if (s > 0) {
        localDoc.deleteText(activeBlockId, s - 1, 1, true, 'backspace');
        reconcileLocal(s - 1);
      }
      syncLocalToRemote();
    }
  });

  const reset = () => {
    isComposing = false;
    composingBlockId = null;
    savedCursor = null;
    watchingImeBlock = false;
    deferredDomReconciles = 0;
    imeDomMutations = 0;
    lastCaretAfterCommit = 0;
    mDom.textContent = '0';
    mDom.className = 'metric-value ok';
    mDefer.textContent = '0';
    mOffset.textContent = '-';
    logBox.textContent = '已重置。';

    const existing = localDoc.getText(activeBlockId);
    localDoc.replaceRange(activeBlockId, 0, existing.length, initialText, true, 'reset');
    syncLocalToRemote();
    reconcileLocal(4);
  };

  const runAutomatedImeStress = async (): Promise<Probe2RunResult> => {
    reset();
    log('[Stress] Start automated IME composition at offset 4 ("林渊站在|破庙门前...").');

    localEl.focus();
    setCaretInContainer(localEl, 4);

    // Fire compositionstart
    localEl.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, cancelable: true, data: '' }));

    const prefixInserts = ['甲', '乙', '丙'];
    const suffixInserts = ['【尾1】', '【尾2】'];
    const schedule = [
      () => remoteDoc.insertText(activeBlockId, 0, prefixInserts[0]!),
      () => remoteDoc.insertText(activeBlockId, remoteDoc.getText(activeBlockId).length, suffixInserts[0]!),
      () => remoteDoc.insertText(activeBlockId, 0, prefixInserts[1]!),
      () => remoteDoc.insertText(activeBlockId, remoteDoc.getText(activeBlockId).length, suffixInserts[1]!),
      () => remoteDoc.insertText(activeBlockId, 0, prefixInserts[2]!),
    ];

    for (let i = 0; i < schedule.length; i++) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      schedule[i]!();
      syncRemoteToLocal();
      log(`[Stress] Remote edit #${i + 1} imported during IME (DOM frozen).`);
    }

    await new Promise((resolve) => setTimeout(resolve, 40));
    localEl.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, cancelable: true, data: '静默' }));

    const localText = localDoc.getText(activeBlockId);
    const remoteText = remoteDoc.getText(activeBlockId);
    const expectedText = '丙乙甲林渊站在静默破庙门前，夜风吹动他的衣袂。【尾1】【尾2】';

    const result: Probe2RunResult = {
      composingBlockDomMutationsDuringIme: imeDomMutations,
      deferredDomReconciles,
      remoteEditsAppliedDuringIme: schedule.length,
      expectedText,
      localText,
      remoteText,
      exactMatch: localText === remoteText && localText === expectedText,
      caretOffsetAfterCommit: lastCaretAfterCommit,
    };

    log(`[Stress] Result exactMatch=${result.exactMatch}, domMutations=${imeDomMutations}, deferred=${deferredDomReconciles}`);
    return result;
  };

  container.querySelector('#p2-run')!.addEventListener('click', () => {
    void runAutomatedImeStress();
  });
  container.querySelector('#p2-remote-prefix')!.addEventListener('click', () => {
    remoteDoc.insertText(activeBlockId, 0, '【前】');
    syncRemoteToLocal();
  });
  container.querySelector('#p2-remote-suffix')!.addEventListener('click', () => {
    remoteDoc.insertText(activeBlockId, remoteDoc.getText(activeBlockId).length, '【后】');
    syncRemoteToLocal();
  });
  container.querySelector('#p2-reset')!.addEventListener('click', reset);

  reconcileLocal(4);
  renderRemote();
  updateEqualityBadge();

  return {
    runAutomatedImeStress,
    getLocalText: () => localDoc.getText(activeBlockId),
    getRemoteText: () => remoteDoc.getText(activeBlockId),
    reset,
  };
}
