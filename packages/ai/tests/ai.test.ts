import { LoroCadratStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  CadratProposalStore,
  ProposalConflictError,
  executeAgentTool,
  extractAgentContext,
} from '../src/index';

describe('@cadrat/ai', () => {
  it('extracts heading breadcrumb path, local window, frontier, and token estimate', () => {
    const store = new LoroCadratStore({ peerId: 1n });
    store.createBlock('第一卷 北境风雪', { type: 'heading', attrs: { level: 1 } });
    store.createBlock('第三十七章 残碑', { type: 'heading', attrs: { level: 2 } });
    const b2 = store.createBlock('雨丝斜织在青石阶上。');
    const b3 = store.createBlock('林渊按住左肩暗伤。');
    store.createBlock('远方传来更鼓声。');

    const ctx = extractAgentContext(store, {
      targetBlockId: b3,
      windowBlocks: 1,
      shadowHints: ['林渊状态：左肩暗伤未愈'],
    });
    expect(ctx.headingPath).toEqual(['第一卷 北境风雪', '第三十七章 残碑']);
    expect(ctx.surroundingBlockIds).toHaveLength(3);
    expect(ctx.surroundingBlockIds[0]).toBe(b2);
    expect(ctx.anchoredMarkdown).toContain('[b:');
    expect(ctx.estimatedTokens).toBeGreaterThan(10);
    expect(ctx.shadowHints).toEqual(['林渊状态：左肩暗伤未愈']);
  });

  it('supports inline_ghost streaming, rebase, single-step undo, and zero-pollution reject', () => {
    const store = new LoroCadratStore({ peerId: 2n });
    const proposals = new CadratProposalStore(store);
    const id = store.createBlock('夜色如墨，林渊停下脚步。');

    const frontBefore = JSON.stringify(store.getFrontier());
    const ghost = proposals.startInlineGhost({
      blockId: id,
      offset: 5,
      reason: '补充感官细节',
      provenance: { source: 'ai-ghost', promptSummary: '续写氛围' },
    });
    proposals.appendChunk(ghost.id, '听见远处传来竹梆声，');
    expect(JSON.stringify(store.getFrontier())).toBe(frontBefore);

    // Human inserts prefix while streaming
    store.insertText(id, 0, '【修订】');
    const ready = proposals.finishStreaming(ghost.id);
    expect(ready.status).toBe('ready');
    expect(ready.rebased).toBe(true);

    proposals.accept(ghost.id);
    expect(store.getText(id)).toBe('【修订】夜色如墨，听见远处传来竹梆声，林渊停下脚步。');

    expect(store.undo()).toBe(true);
    expect(store.getText(id)).toBe('【修订】夜色如墨，林渊停下脚步。');

    // Reject zero pollution
    const g2 = proposals.startInlineGhost({
      blockId: id,
      offset: 0,
      reason: 'discard',
      provenance: { source: 'ai-ghost', promptSummary: 'noop' },
    });
    proposals.appendChunk(g2.id, '无用前缀');
    const f2 = JSON.stringify(store.getFrontier());
    proposals.reject(g2.id);
    expect(JSON.stringify(store.getFrontier())).toBe(f2);
  });

  it('handles inline_patch rebase, conflict blocking, and single-step undo', () => {
    const store = new LoroCadratStore({ peerId: 3n });
    const proposals = new CadratProposalStore(store);
    const id = store.createBlock('岸边灯火一明一灭，林渊心中愈发警惕。');

    const target = '心中愈发警惕';
    const start = store.getText(id).indexOf(target);
    const p = proposals.startInlinePatch({
      blockId: id,
      startOffset: start,
      endOffset: start + target.length,
      reason: '去模板化',
      provenance: { source: 'ai-lint', ruleId: 'anti-slop', promptSummary: '动作替代心理套话' },
    });
    proposals.appendChunk(p.id, '指尖悄悄扣紧刀柄');

    store.insertText(id, 0, '三更时分，');
    const ready = proposals.finishStreaming(p.id);
    expect(ready.status).toBe('ready');
    expect(ready.rebased).toBe(true);

    proposals.accept(p.id);
    expect(store.getText(id)).toBe('三更时分，岸边灯火一明一灭，林渊指尖悄悄扣紧刀柄。');

    store.undo();
    expect(store.getText(id)).toBe('三更时分，岸边灯火一明一灭，林渊心中愈发警惕。');

    // Conflict scenario
    const c = proposals.startInlinePatch({
      blockId: id,
      startOffset: 5,
      endOffset: 13,
      reason: '改景',
      provenance: { source: 'ai', promptSummary: 'conflict test' },
    });
    proposals.appendChunk(c.id, '江面漆黑');
    store.replaceRange(id, 7, 9, '火光');
    const conflicted = proposals.finishStreaming(c.id);
    expect(conflicted.status).toBe('conflict');
    expect(() => proposals.accept(c.id)).toThrow(ProposalConflictError);
  });

  it('commits multi-block block_patch as 1 atomic Undo step and routes Agent tool calls', () => {
    const store = new LoroCadratStore({ peerId: 4n });
    const proposals = new CadratProposalStore(store);
    const id = store.createBlock('旧场景摘要。');

    const res = executeAgentTool(store, proposals, {
      tool: 'replace_block',
      targetBlockId: id,
      blocks: [
        { type: 'paragraph', text: '雨点砸在庙檐上，水帘遮住了巷口。' },
        { type: 'paragraph', text: '林渊压低呼吸，退入阴影。' },
      ],
      reason: '节拍展开为正文',
      provenance: { source: 'scene-beat', promptSummary: '展开第一拍' },
    });
    expect(res.kind).toBe('proposal');
    if (res.kind !== 'proposal') return;

    proposals.accept(res.proposal.id);
    expect(store.getBlocks()).toHaveLength(2);
    expect(store.getBlocks()[0]!.provenance?.author).toBe('ai');
    expect(store.getBlocks()[1]!.text).toBe('林渊压低呼吸，退入阴影。');

    // Single Undo rolls back both blocks atomically
    expect(store.undo()).toBe(true);
    expect(store.getBlocks()).toHaveLength(1);
    expect(store.getBlocks()[0]!.text).toBe('旧场景摘要。');

    // insert_after, propose_range_edit, emit_diagnostic
    const ins = executeAgentTool(store, proposals, {
      tool: 'insert_after',
      targetBlockId: id,
      blocks: [{ text: '新增段落。' }],
      reason: '补充转场',
      provenance: { source: 'agent', promptSummary: 'add' },
    });
    expect(ins.kind).toBe('proposal');

    const rng = executeAgentTool(store, proposals, {
      tool: 'propose_range_edit',
      targetBlockId: id,
      startOffset: 0,
      endOffset: 3,
      proposedText: '新章节',
      reason: '润色',
      provenance: { source: 'agent', promptSummary: 'range' },
    });
    expect(rng.kind).toBe('proposal');

    const diag = executeAgentTool(store, proposals, {
      tool: 'emit_diagnostic',
      targetBlockId: id,
      start: 0,
      end: 3,
      severity: 'warning',
      ruleId: 'test/rule',
      message: '测试警告',
    });
    expect(diag.kind).toBe('diagnostic');
    if (diag.kind === 'diagnostic') {
      expect(diag.diagnostic.severity).toBe('warning');
    }
  });
});
