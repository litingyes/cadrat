import { describe, expect, it } from 'vitest';
import { LoroDocModel } from '../../src/core/loro-doc-model';
import { ProposalConflictError, ProposalEngine } from '../../src/core/proposal-engine';
import { PROBE4_SEED_BLOCKS, VERBOSE_SAMPLE_HTML } from '../../src/core/sample-fiction';

describe('LoroDocModel', () => {
  it('supports block CRUD, Movable Tree reparenting keeping stable Block IDs, and Undo/Redo', () => {
    const model = new LoroDocModel({ peerId: 1n });
    const b1 = model.createBlock('第一章 序幕', 'heading');
    const b2 = model.createBlock('林渊踏入雨夜。', 'paragraph');
    const b3 = model.createBlock('青玉佩微光一闪。', 'paragraph');

    expect(model.getBlocks().map((b) => b.blockId)).toEqual([b1.blockId, b2.blockId, b3.blockId]);

    // Move b3 before b2 (index 1) — stable Block ID must be preserved.
    model.moveBlock(b3.blockId, 1);
    expect(model.getBlocks().map((b) => b.blockId)).toEqual([b1.blockId, b3.blockId, b2.blockId]);

    // Undo move
    expect(model.undo()).toBe(true);
    expect(model.getBlocks().map((b) => b.blockId)).toEqual([b1.blockId, b2.blockId, b3.blockId]);

    // Redo move
    expect(model.redo()).toBe(true);
    expect(model.getBlocks().map((b) => b.blockId)).toEqual([b1.blockId, b3.blockId, b2.blockId]);

    // Split & atomic undo
    model.splitBlock(b2.blockId, 2);
    expect(model.getBlocks().length).toBe(4);
    expect(model.getText(b2.blockId)).toBe('林渊');
    expect(model.getBlocks()[3]!.text).toBe('踏入雨夜。');
    expect(model.undo()).toBe(true);
    expect(model.getBlocks().length).toBe(3);
    expect(model.getText(b2.blockId)).toBe('林渊踏入雨夜。');
  });

  it('performs atomic cross-block delete and merge with single-step Undo', () => {
    const model = new LoroDocModel({ peerId: 10n });
    const b1 = model.createBlock('第一段开头结尾');
    model.createBlock('中间将被删除的段落');
    const b3 = model.createBlock('第三段前缀后缀');

    const res = model.deleteCrossBlockRange(b1.blockId, 4, b3.blockId, 5);
    expect(res.caretBlockId).toBe(b1.blockId);
    expect(res.caretOffset).toBe(4);
    expect(model.getBlocks().length).toBe(1);
    expect(model.getText(b1.blockId)).toBe('第一段开后缀');

    expect(model.undo()).toBe(true);
    expect(model.getBlocks().length).toBe(3);
    expect(model.getBlocks().map((b) => b.text)).toEqual([
      '第一段开头结尾',
      '中间将被删除的段落',
      '第三段前缀后缀',
    ]);
  });

  it('projects compact Anchored Markdown with >= 50% token reduction vs verbose HTML', () => {
    const model = new LoroDocModel({ peerId: 2n });
    for (const seed of PROBE4_SEED_BLOCKS) {
      model.createBlock(seed.text, seed.type);
    }
    const metrics = model.measureAnchoredMarkdownVsHtml(VERBOSE_SAMPLE_HTML);
    expect(metrics.markdown).toContain('[b:');
    expect(metrics.charReductionPct).toBeGreaterThanOrEqual(50);
    expect(metrics.tokenReductionPct).toBeGreaterThanOrEqual(50);
  });

  it('resolves Loro Cursor correctly across concurrent prefix and suffix edits', () => {
    const local = new LoroDocModel({ peerId: 1n });
    const remote = new LoroDocModel({ peerId: 2n });
    const { blockId } = local.createBlock('林渊站在破庙门前');
    remote.importUpdate(local.exportSnapshot());

    // Caret sits between '在' (3) and '破' (4). side=1 binds to '破' so prefix inserts shift right
    // and suffix inserts leave offset unchanged.
    const cursorAfterPrefix = local.getCursor(blockId, 4, 1);

    remote.insertText(blockId, 0, '【远端前】');
    remote.insertText(blockId, remote.getText(blockId).length, '【远端后】');
    local.importUpdate(remote.exportUpdate());

    const resolved = local.resolveCursor(cursorAfterPrefix);
    expect(resolved.offset).toBe(4 + '【远端前】'.length);
    local.insertText(blockId, resolved.offset, '静默');
    remote.importUpdate(local.exportUpdate());
    expect(local.getText(blockId)).toBe('【远端前】林渊站在静默破庙门前【远端后】');
    expect(remote.getText(blockId)).toBe(local.getText(blockId));
  });

  it('converges deterministically across 3 concurrent peers over 240 randomized operations', () => {
    const peers = [
      new LoroDocModel({ peerId: 101n }),
      new LoroDocModel({ peerId: 202n }),
      new LoroDocModel({ peerId: 303n }),
    ];

    const seed = peers[0]!.createBlock('初始序章文本');
    peers[1]!.importUpdate(peers[0]!.exportSnapshot());
    peers[2]!.importUpdate(peers[0]!.exportSnapshot());

    let rng = 42;
    const rand = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 0xffffffff;
    };

    const updates: Uint8Array[] = [];
    for (let step = 0; step < 240; step++) {
      const pIdx = Math.floor(rand() * peers.length);
      const peer = peers[pIdx]!;
      const blocks = peer.getBlocks();
      const op = rand();

      if (op < 0.2 && blocks.length > 0) {
        peer.createBlock(`句${step}`, 'paragraph', { index: Math.floor(rand() * (blocks.length + 1)) });
      } else if (op < 0.7 && blocks.length > 0) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        const pos = Math.floor(rand() * (b.length + 1));
        peer.insertText(b.blockId, pos, `[${pIdx}:${step % 10}]`);
      } else if (op < 0.9 && blocks.length > 0) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        if (b.length > 2) {
          const pos = Math.floor(rand() * (b.length - 1));
          peer.deleteText(b.blockId, pos, 1);
        }
      } else if (blocks.length > 1) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        const to = Math.floor(rand() * blocks.length);
        peer.moveBlock(b.blockId, to);
      }

      updates.push(peer.exportUpdate());

      // Periodically shuffle-deliver a subset of updates out of order
      if (step % 15 === 0) {
        for (const p of peers) {
          for (let i = updates.length - 1; i >= 0; i -= 2) {
            p.importUpdate(updates[i]!);
          }
        }
      }
    }

    // Final full gossip
    const allSnaps = peers.map((p) => p.exportSnapshot());
    for (const p of peers) {
      for (const snap of allSnaps) {
        p.importUpdate(snap);
      }
    }

    const md0 = peers[0]!.toAnchoredMarkdown();
    const ids0 = peers[0]!.getBlocks().map((b) => b.blockId);
    expect(peers[1]!.toAnchoredMarkdown()).toBe(md0);
    expect(peers[2]!.toAnchoredMarkdown()).toBe(md0);
    expect(peers[1]!.getBlocks().map((b) => b.blockId)).toEqual(ids0);
    expect(peers[2]!.getBlocks().map((b) => b.blockId)).toEqual(ids0);
    // Keep TS happy about seed reference
    expect(seed.blockId).toBeTruthy();
  });
});

describe('ProposalEngine', () => {
  it('isolates streaming writes, rebases non-overlapping edits, and commits 1 atomic Undo step', () => {
    const model = new LoroDocModel({ peerId: 1n });
    const { blockId } = model.createBlock('岸边灯火一明一灭，林渊想起三日前师傅的叮嘱，心中愈发警惕。');
    const engine = new ProposalEngine(model);

    const target = '心中愈发警惕';
    const text0 = model.getText(blockId);
    const start = text0.indexOf(target);
    const end = start + target.length;

    const frontiersBefore = JSON.stringify(model.getFrontiers());
    const proposal = engine.startRangeProposal({
      blockId,
      startOffset: start,
      endOffset: end,
      reason: '强化紧迫感',
      provenance: { source: 'ai-draft', promptSummary: '去模板化润色' },
    });

    engine.appendChunk(proposal.id, '指尖无意识');
    engine.appendChunk(proposal.id, '扣紧了腰间刀柄');

    // Primary LoroDoc must remain untouched while streaming
    expect(JSON.stringify(model.getFrontiers())).toBe(frontiersBefore);
    expect(model.getText(blockId)).toBe(text0);

    // Human edits non-overlapping prefix during streaming
    model.insertText(blockId, 0, '【修订】');
    const depthBeforeAccept = model.getUndoDepth();

    const ready = engine.finishStreaming(proposal.id);
    expect(ready.status).toBe('ready');
    expect(ready.rebased).toBe(true);
    expect(ready.resolvedStart).toBe(start + '【修订】'.length);

    const accepted = engine.acceptProposal(proposal.id);
    expect(accepted.status).toBe('accepted');
    expect(model.getUndoDepth()).toBe(depthBeforeAccept + 1);
    expect(model.getText(blockId)).toBe('【修订】岸边灯火一明一灭，林渊想起三日前师傅的叮嘱，指尖无意识扣紧了腰间刀柄。');

    // Single Undo rolls back entire AI proposal atomically while preserving human edit
    expect(model.undo()).toBe(true);
    expect(model.getText(blockId)).toBe('【修订】岸边灯火一明一灭，林渊想起三日前师傅的叮嘱，心中愈发警惕。');
  });

  it('transitions to conflict when human edits overlap target span and blocks blind accept', () => {
    const model = new LoroDocModel({ peerId: 1n });
    const { blockId } = model.createBlock('船夫低头理着湿漉漉的缆绳。');
    const engine = new ProposalEngine(model);

    const proposal = engine.startRangeProposal({
      blockId,
      startOffset: 2,
      endOffset: 11,
      reason: '增加神态描写',
      provenance: { source: 'ai-draft', promptSummary: '润色动作' },
    });
    engine.appendChunk(proposal.id, '眉头紧锁地拽紧了发沉的麻绳');

    // Human modifies inside [2, 11): indices [4, 6) are '理着'
    model.replaceRange(blockId, 4, 6, '缓慢');

    const resolved = engine.finishStreaming(proposal.id);
    expect(resolved.status).toBe('conflict');
    expect(() => engine.acceptProposal(proposal.id)).toThrow(ProposalConflictError);
    // Human text stays intact
    expect(model.getText(blockId)).toBe('船夫低头缓慢湿漉漉的缆绳。');
  });

  it('leaves LoroDoc frontiers and UndoManager completely untouched on reject', () => {
    const model = new LoroDocModel({ peerId: 1n });
    const { blockId } = model.createBlock('林渊按住左肩暗伤，望向雾气深处。');
    const engine = new ProposalEngine(model);

    const frontiersBefore = JSON.stringify(model.getFrontiers());
    const depthBefore = model.getUndoDepth();
    const textBefore = model.getText(blockId);

    const proposal = engine.startRangeProposal({
      blockId,
      startOffset: 0,
      endOffset: 8,
      reason: '测试拒绝零污染',
      provenance: { source: 'ai-draft', promptSummary: 'noop' },
    });
    engine.appendChunk(proposal.id, '改写片段');
    engine.finishStreaming(proposal.id);
    const rejected = engine.rejectProposal(proposal.id);

    expect(rejected.status).toBe('rejected');
    expect(JSON.stringify(model.getFrontiers())).toBe(frontiersBefore);
    expect(model.getUndoDepth()).toBe(depthBefore);
    expect(model.getText(blockId)).toBe(textBefore);
  });
});
