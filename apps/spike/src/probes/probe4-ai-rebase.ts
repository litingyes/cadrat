import type { TreeID } from 'loro-crdt';
import {
  HighlightRegistryManager,
  buildStaticRangesForBlock,
  collectTextNodes,
} from '../core/highlight-registry';
import { LoroDocModel } from '../core/loro-doc-model';
import { ProposalEngine, type ProposalRecord } from '../core/proposal-engine';
import { PROBE4_SEED_BLOCKS, VERBOSE_SAMPLE_HTML } from '../core/sample-fiction';

export interface Probe4ScenarioResult {
  scenario: 'A-rebase' | 'B-conflict' | 'C-reject';
  passed: boolean;
  details: Record<string, unknown>;
}

export interface Probe4Api {
  runScenarioA: () => Promise<Probe4ScenarioResult>;
  runScenarioB: () => Promise<Probe4ScenarioResult>;
  runScenarioC: () => Promise<Probe4ScenarioResult>;
  getTokenMetrics: () => {
    markdownChars: number;
    htmlChars: number;
    charReductionPct: number;
    tokenReductionPct: number;
  };
  reset: () => void;
}

export function mountProbe4(container: HTMLElement): Probe4Api {
  let model = new LoroDocModel({ peerId: 1n });
  let engine = new ProposalEngine(model);
  const registry = new HighlightRegistryManager();
  let activeProposalId: string | null = null;
  let blockIds: TreeID[] = [];

  container.innerHTML = `
    <div class="probe-card">
      <h2>Probe 4：AI 流式 Proposal 隔离 / 并发变基冲突 / 双态表示</h2>
      <p class="lead">
        AI 流式 Token 写入独立的 <code>ProposalStore</code>，绝不提前污染主 <code>LoroDoc</code> 与撤销栈。
        人类编辑非重叠区自动变基；编辑重叠区进入 <code>conflict</code> 态阻止盲目 Accept；Accept 打包为单次原子 Undo 事务。
      </p>
      <div class="toolbar">
        <button class="btn primary" id="p4-scen-a">场景 A：非重叠自动变基</button>
        <button class="btn" id="p4-scen-b">场景 B：重叠冲突检测</button>
        <button class="btn" id="p4-scen-c">场景 C：Reject 零污染</button>
        <button class="btn" id="p4-undo">Undo</button>
        <button class="btn" id="p4-reset">重置章节</button>
      </div>
      <div id="p4-editor" class="editor-surface"></div>
      <div id="p4-proposal-slot"></div>
      <div class="metrics-grid">
        <div class="metric-box"><div class="metric-label">HTML vs Anchored MD 字符压缩</div><div class="metric-value ok" id="p4-m-char">-</div></div>
        <div class="metric-box"><div class="metric-label">Token 估算压缩</div><div class="metric-value ok" id="p4-m-tok">-</div></div>
        <div class="metric-box"><div class="metric-label">Undo 深度</div><div class="metric-value" id="p4-m-undo">0</div></div>
        <div class="metric-box"><div class="metric-label">Proposal 状态</div><div class="metric-value" id="p4-m-status">idle</div></div>
      </div>
      <div class="panel-sub" style="margin-top:12px;">
        <h3>双态表示：Anchored Markdown 投影（供 Agent 精准落刀）</h3>
        <pre id="p4-md" class="anchored-md"></pre>
      </div>
      <div id="p4-log" class="log-box">准备就绪。</div>
    </div>
  `;

  const editorEl = container.querySelector<HTMLElement>('#p4-editor')!;
  const proposalSlot = container.querySelector<HTMLElement>('#p4-proposal-slot')!;
  const mChar = container.querySelector<HTMLElement>('#p4-m-char')!;
  const mTok = container.querySelector<HTMLElement>('#p4-m-tok')!;
  const mUndo = container.querySelector<HTMLElement>('#p4-m-undo')!;
  const mStatus = container.querySelector<HTMLElement>('#p4-m-status')!;
  const mdPre = container.querySelector<HTMLElement>('#p4-md')!;
  const logBox = container.querySelector<HTMLElement>('#p4-log')!;

  const log = (msg: string) => {
    logBox.textContent += `\n${msg}`;
    logBox.scrollTop = logBox.scrollHeight;
  };

  const reset = () => {
    model = new LoroDocModel({ peerId: 1n });
    engine = new ProposalEngine(model);
    activeProposalId = null;
    blockIds = PROBE4_SEED_BLOCKS.map((b) => model.createBlock(b.text, b.type).blockId);
    registry.clearLayer('cadrat-ai-diff-del');
    logBox.textContent = '章节已重置。';
    render();
  };

  const renderProposalWidget = (rec: ProposalRecord | null) => {
    if (!rec) {
      proposalSlot.replaceChildren();
      registry.clearLayer('cadrat-ai-diff-del');
      mStatus.textContent = 'idle';
      return;
    }

    mStatus.textContent = `${rec.status}${rec.rebased ? ' (rebased)' : ''}`;

    // Paint deletion highlight using CSS Custom Highlight API (zero DOM mutation)
    if (rec.status === 'streaming' || rec.status === 'ready' || rec.status === 'conflict') {
      const targetEl = editorEl.querySelector<HTMLElement>(`[data-block-id="${rec.blockId}"]`);
      if (targetEl) {
        const entries = collectTextNodes(targetEl);
        registry.setLayerRanges(
          'cadrat-ai-diff-del',
          buildStaticRangesForBlock(entries, rec.resolvedStart, rec.resolvedEnd),
        );
      }
    } else {
      registry.clearLayer('cadrat-ai-diff-del');
    }

    const card = document.createElement('div');
    card.className = `proposal-widget ${rec.status === 'conflict' ? 'conflict' : ''}`;
    card.setAttribute('contenteditable', 'false');

    const meta = document.createElement('div');
    meta.className = 'proposal-meta';
    const badge = document.createElement('span');
    badge.className = `status-pill ${rec.status}`;
    badge.textContent = rec.status;
    meta.append(badge, document.createTextNode(` · ${rec.reason} · ${rec.provenance.source} · rebased=${rec.rebased}`));

    const preview = document.createElement('div');
    preview.className = 'proposal-preview';
    preview.textContent =
      rec.status === 'conflict'
        ? `原文快照: "${rec.originalSlice}"\n人类最新: "${rec.currentSliceAtResolved}"\nAI 提案: "${rec.proposedText}"`
        : `+ ${rec.proposedText}`;

    const actions = document.createElement('div');
    actions.className = 'toolbar';
    actions.style.marginBottom = '0';

    const acceptBtn = document.createElement('button');
    acceptBtn.className = 'btn primary';
    acceptBtn.textContent = 'Accept（单步原子撤销）';
    acceptBtn.disabled = rec.status !== 'ready';
    acceptBtn.addEventListener('click', () => {
      engine.acceptProposal(rec.id);
      render();
    });

    const rejectBtn = document.createElement('button');
    rejectBtn.className = 'btn danger';
    rejectBtn.textContent = 'Reject（零污染丢弃）';
    rejectBtn.disabled = rec.status === 'accepted' || rec.status === 'rejected';
    rejectBtn.addEventListener('click', () => {
      engine.rejectProposal(rec.id);
      render();
    });

    actions.append(acceptBtn, rejectBtn);
    card.append(meta, preview, actions);
    proposalSlot.replaceChildren(card);
  };

  const render = () => {
    const blocks = model.getBlocks();
    const frag = document.createDocumentFragment();
    for (const blk of blocks) {
      const row = document.createElement('div');
      row.className = 'block-row';
      const anchor = document.createElement('span');
      anchor.className = 'block-anchor';
      anchor.textContent = `b:${blk.shortId}`;
      const content = document.createElement('div');
      content.className = 'block-editable';
      content.dataset.blockId = blk.blockId;
      content.dataset.type = blk.type;
      content.textContent = blk.text;
      row.append(anchor, content);
      frag.append(row);
    }
    editorEl.replaceChildren(frag);

    const metrics = model.measureAnchoredMarkdownVsHtml(VERBOSE_SAMPLE_HTML);
    mChar.textContent = `${metrics.charReductionPct}% (${metrics.markdownChars}/${metrics.htmlChars})`;
    mTok.textContent = `${metrics.tokenReductionPct}% (${metrics.markdownEstTokens}/${metrics.htmlEstTokens})`;
    mUndo.textContent = String(model.getUndoDepth());
    mdPre.textContent = metrics.markdown;

    const rec = activeProposalId ? engine.get(activeProposalId) ?? null : null;
    renderProposalWidget(rec);
  };

  const streamChunks = async (proposalId: string, chunks: string[]) => {
    for (const chunk of chunks) {
      engine.appendChunk(proposalId, chunk);
      render();
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  const runScenarioA = async (): Promise<Probe4ScenarioResult> => {
    reset();
    const targetBlockId = blockIds[3]!;
    const originalText = model.getText(targetBlockId);
    const targetSlice = '心中愈发警惕';
    const start = originalText.indexOf(targetSlice);
    const end = start + targetSlice.length;

    const frontiersBefore = JSON.stringify(model.getFrontiers());
    const p = engine.startRangeProposal({
      blockId: targetBlockId,
      startOffset: start,
      endOffset: end,
      reason: '强化动作细节与紧迫感',
      provenance: { source: 'ai-draft', ruleId: 'style-show-dont-tell', promptSummary: '场景 A 变基演示' },
    });
    activeProposalId = p.id;

    await streamChunks(p.id, ['指尖', '悄悄', '搭上了', '腰间刀柄']);
    const frontiersWhileStreaming = JSON.stringify(model.getFrontiers());
    const untouchedWhileStreaming = frontiersWhileStreaming === frontiersBefore;

    // Human edits non-overlapping prefix while AI streams
    model.insertText(targetBlockId, 0, '【作者批注】');
    const depthBeforeAccept = model.getUndoDepth();
    const textBeforeAccept = model.getText(targetBlockId);

    const ready = engine.finishStreaming(p.id);
    render();

    engine.acceptProposal(p.id);
    const textAfterAccept = model.getText(targetBlockId);
    const depthAfterAccept = model.getUndoDepth();

    model.undo();
    const textAfterSingleUndo = model.getText(targetBlockId);
    render();

    const passed =
      untouchedWhileStreaming &&
      ready.status === 'ready' &&
      ready.rebased &&
      depthAfterAccept === depthBeforeAccept + 1 &&
      textAfterAccept.includes('指尖悄悄搭上了腰间刀柄') &&
      textAfterSingleUndo === textBeforeAccept;

    log(`[Scenario A] passed=${passed}, rebased=${ready.rebased}, undoRestored=${textAfterSingleUndo === textBeforeAccept}`);
    return {
      scenario: 'A-rebase',
      passed,
      details: { untouchedWhileStreaming, rebased: ready.rebased, textAfterAccept, textAfterSingleUndo },
    };
  };

  const runScenarioB = async (): Promise<Probe4ScenarioResult> => {
    reset();
    const targetBlockId = blockIds[2]!;
    const p = engine.startRangeProposal({
      blockId: targetBlockId,
      startOffset: 2,
      endOffset: 11,
      reason: '增强人物动作质感',
      provenance: { source: 'ai-draft', promptSummary: '场景 B 冲突检测' },
    });
    activeProposalId = p.id;
    await streamChunks(p.id, ['眉头紧锁地', '拽紧了沉重麻绳']);

    // Human modifies overlapping span
    model.replaceRange(targetBlockId, 4, 6, '缓慢');
    const resolved = engine.finishStreaming(p.id);
    let blindAcceptBlocked = false;
    try {
      engine.acceptProposal(p.id);
    } catch {
      blindAcceptBlocked = true;
    }
    render();

    const passed = resolved.status === 'conflict' && blindAcceptBlocked;
    log(`[Scenario B] passed=${passed}, status=${resolved.status}, blindAcceptBlocked=${blindAcceptBlocked}`);
    return {
      scenario: 'B-conflict',
      passed,
      details: { status: resolved.status, blindAcceptBlocked, humanText: model.getText(targetBlockId) },
    };
  };

  const runScenarioC = async (): Promise<Probe4ScenarioResult> => {
    reset();
    const targetBlockId = blockIds[1]!;
    const frontiersBefore = JSON.stringify(model.getFrontiers());
    const depthBefore = model.getUndoDepth();
    const textBefore = model.getText(targetBlockId);

    const p = engine.startRangeProposal({
      blockId: targetBlockId,
      startOffset: 0,
      endOffset: 6,
      reason: '备选氛围改写',
      provenance: { source: 'ai-draft', promptSummary: '场景 C 拒绝零污染' },
    });
    activeProposalId = p.id;
    await streamChunks(p.id, ['夜雾浓得', '化不开']);
    engine.finishStreaming(p.id);
    const rejected = engine.rejectProposal(p.id);
    render();

    const passed =
      rejected.status === 'rejected' &&
      JSON.stringify(model.getFrontiers()) === frontiersBefore &&
      model.getUndoDepth() === depthBefore &&
      model.getText(targetBlockId) === textBefore;

    log(`[Scenario C] passed=${passed}, status=${rejected.status}`);
    return {
      scenario: 'C-reject',
      passed,
      details: { status: rejected.status, frontiersUnchanged: JSON.stringify(model.getFrontiers()) === frontiersBefore },
    };
  };

  container.querySelector('#p4-scen-a')!.addEventListener('click', () => {
    void runScenarioA();
  });
  container.querySelector('#p4-scen-b')!.addEventListener('click', () => {
    void runScenarioB();
  });
  container.querySelector('#p4-scen-c')!.addEventListener('click', () => {
    void runScenarioC();
  });
  container.querySelector('#p4-undo')!.addEventListener('click', () => {
    model.undo();
    render();
  });
  container.querySelector('#p4-reset')!.addEventListener('click', reset);

  reset();

  return {
    runScenarioA,
    runScenarioB,
    runScenarioC,
    getTokenMetrics: () => {
      const m = model.measureAnchoredMarkdownVsHtml(VERBOSE_SAMPLE_HTML);
      return {
        markdownChars: m.markdownChars,
        htmlChars: m.htmlChars,
        charReductionPct: m.charReductionPct,
        tokenReductionPct: m.tokenReductionPct,
      };
    },
    reset,
  };
}
