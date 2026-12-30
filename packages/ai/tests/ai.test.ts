import { LoroCadratStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  CadratProposalStore,
  ProposalConflictError,
  createAnthropicProvider,
  createLocalDemoProvider,
  createOpenAICompatibleProvider,
  executeAgentTool,
  extractAgentContext,
  streamProposalFromProvider,
  type AiFetchLike,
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

  it('parses split UTF-8 SSE frames from OpenAI-compatible and Anthropic providers and surfaces HTTP errors', async () => {
    const enc = new TextEncoder();
    const makeByteReader = (chunks: Uint8Array[]) => {
      let i = 0;
      return {
        async read() {
          if (i >= chunks.length) return { done: true, value: undefined };
          return { done: false, value: chunks[i++]! };
        },
      };
    };

    // Split a multi-byte CJK character across two byte chunks inside OpenAI SSE
    const fullOpenAi = enc.encode(
      ': keep-alive\n\ndata: {"choices":[{"delta":{"content":"雨夜"}}]}\n\ndata: {"choices":[{"delta":{"content":"追踪"}}]}\n\ndata: [DONE]\n\n',
    );
    const splitAt = fullOpenAi.indexOf(enc.encode('夜')[0]!) + 1;
    const mockOpenAiFetch: AiFetchLike = async () => ({
      ok: true,
      status: 200,
      text: async () => '',
      body: {
        getReader: () =>
          makeByteReader([fullOpenAi.slice(0, splitAt), fullOpenAi.slice(splitAt)]),
      },
    });

    const store = new LoroCadratStore({ peerId: 10n });
    const b1 = store.createBlock('林渊停在巷口。');
    const context = extractAgentContext(store, { targetBlockId: b1 });

    const openai = createOpenAICompatibleProvider({
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'sk-test',
      model: 'gpt-test',
      fetch: mockOpenAiFetch,
    });
    let openAiText = '';
    for await (const c of openai.streamCompletion({ intent: 'continue', context })) {
      openAiText += c.delta;
    }
    expect(openAiText).toBe('雨夜追踪');

    // Error status handling
    const badProvider = createOpenAICompatibleProvider({
      baseUrl: 'https://api.example.test/v1',
      apiKey: 'bad',
      model: 'gpt-test',
      fetch: async () => ({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'Invalid key',
        body: null,
      }),
    });
    await expect(async () => {
      for await (const _ of badProvider.streamCompletion({ intent: 'continue', context })) {
        // noop
      }
    }).rejects.toThrow('401');

    // Anthropic streaming content_block_delta
    const anthropicBytes = enc.encode(
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"青玉"}}\n\n' +
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"生温。"}}\n\n',
    );
    const anthropic = createAnthropicProvider({
      apiKey: 'ant-test',
      model: 'claude-test',
      fetch: async () => ({
        ok: true,
        status: 200,
        text: async () => '',
        body: { getReader: () => makeByteReader([anthropicBytes]) },
      }),
    });
    let anthropicText = '';
    for await (const c of anthropic.streamCompletion({ intent: 'rewrite', context })) {
      anthropicText += c.delta;
    }
    expect(anthropicText).toBe('青玉生温。');
  });

  it('streams local demo proposals with rebase, conflict detection, and zero-pollution abort', async () => {
    const store = new LoroCadratStore({ peerId: 11n });
    const proposals = new CadratProposalStore(store);
    const provider = createLocalDemoProvider({ chunkDelayMs: 5 });
    const b1 = store.createBlock('雨丝斜织在青石巷尽头，林渊按住左肩。');

    // 1. inline_ghost normal stream -> accept -> undo
    const g = await streamProposalFromProvider(store, proposals, provider, {
      kind: 'inline_ghost',
      targetBlockId: b1,
      offset: store.getText(b1).length,
      intent: 'continue',
      reason: '续写',
    });
    expect(g.status).toBe('ready');
    proposals.accept(g.proposalId);
    expect(store.getText(b1)).toContain('檐角铜铃');
    store.undo();
    expect(store.getText(b1)).toBe('雨丝斜织在青石巷尽头，林渊按住左肩。');

    // 2. Mid-stream non-overlapping edit auto-rebases
    const pPromise = streamProposalFromProvider(store, proposals, provider, {
      kind: 'inline_patch',
      targetBlockId: b1,
      startOffset: 11,
      endOffset: 18,
      intent: 'rewrite',
      reason: '润色',
    });
    store.insertText(b1, 0, '【序】');
    const pRes = await pPromise;
    expect(pRes.status).toBe('ready');
    expect(pRes.proposal.rebased).toBe(true);

    // 3. Mid-stream overlapping edit transitions to conflict
    const cPromise = streamProposalFromProvider(store, proposals, provider, {
      kind: 'inline_patch',
      targetBlockId: b1,
      startOffset: 0,
      endOffset: 6,
      intent: 'tighten',
      reason: '精简',
    });
    store.replaceRange(b1, 1, 3, '改');
    const cRes = await cPromise;
    expect(cRes.status).toBe('conflict');

    // 4. Mid-stream abort rejects with zero CRDT/Undo pollution
    const ac = new AbortController();
    const frontierBefore = JSON.stringify(store.getFrontier());
    const abortPromise = streamProposalFromProvider(
      store,
      proposals,
      createLocalDemoProvider({ chunkDelayMs: 15 }),
      {
        kind: 'inline_ghost',
        targetBlockId: b1,
        offset: 0,
        reason: 'abort test',
        signal: ac.signal,
      },
    );
    setTimeout(() => ac.abort(), 20);
    const aborted = await abortPromise;
    expect(aborted.status).toBe('aborted');
    expect(aborted.proposal.status).toBe('rejected');
    expect(JSON.stringify(store.getFrontier())).toBe(frontierBefore);
  });
});
