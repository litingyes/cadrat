import {
  CadratEditor,
  nextGraphemeBoundary,
  type BlockNode,
  type BlockType,
  type InlineMarks,
} from '@cadrat/core';
import { describe, expect, it } from 'vitest';
import { LoroCadratStore } from '../src/index';

const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

function graphemeOffsets(text: string): number[] {
  const offsets: number[] = [0];
  let cursor = 0;
  while (cursor < text.length) {
    const next = nextGraphemeBoundary(text, cursor);
    if (next <= cursor) break;
    offsets.push(next);
    cursor = next;
  }
  return offsets;
}

function canonicalizeRecord(rec: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!rec) return {};
  const entries = Object.entries(rec)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

function canonicalizeBlocks(blocks: BlockNode[]) {
  return blocks.map((b) => ({
    id: b.id,
    type: b.type,
    attrs: canonicalizeRecord(b.attrs),
    runs: b.runs.map((r) => ({
      text: r.text,
      marks: canonicalizeRecord(r.marks as Record<string, unknown> | undefined) as InlineMarks,
    })),
  }));
}

describe('LoroCadratStore chaos convergence', () => {
  it(
    'converges 100% across 5 peers over 10,000 randomized operations with unreliable delivery',
    { timeout: 60_000 },
    () => {
      const peers = [1001n, 1002n, 1003n, 1004n, 1005n].map(
        (peerId) => new LoroCadratStore({ peerId }),
      );
      const editors = peers.map((p) => new CadratEditor(p));

      peers[0]!.createBlock('混沌压测章节', { type: 'heading', attrs: { level: 1 } });
      peers[0]!.createBlock('林渊在雨夜中握紧青玉佩👨‍👩‍👧‍👦，静待风起。');
      peers[0]!.createBlock('苏晚照核对城南密档。', { type: 'task', attrs: { checked: false } });
      const seedSnap = peers[0]!.exportSnapshot();
      for (let i = 1; i < peers.length; i++) {
        peers[i]!.importUpdate(seedSnap);
      }

      // Deterministic LCG PRNG
      let rng = 20261231;
      const rand = () => {
        rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
        return rng / 0x100000000;
      };

      const BLOCK_TYPES: BlockType[] = ['paragraph', 'heading', 'bullet', 'task', 'callout'];
      const INSERT_SAMPLES = ['风', '雨', '林渊', 'a', 'b', '👨‍👩‍👧‍👦', '「」', '1'];
      const MARKS = ['bold', 'italic', 'code', 'entity'] as const;

      const recentPackets: Uint8Array[] = [];
      const droppedQueue: Uint8Array[] = [];
      const totalOps = 10_000;
      let undoCount = 0;
      let redoCount = 0;
      let deliveredPackets = 0;
      let duplicatePackets = 0;
      let capturedLocalPackets = 0;

      // Capture genuine incremental CRDT deltas via subscribeLocalUpdates (O(delta), not full doc export).
      const unsubs = peers.map((peer) =>
        peer.subscribeLocalUpdates((pkt) => {
          if (pkt.byteLength === 0) return;
          capturedLocalPackets++;
          if (rand() < 0.15) {
            droppedQueue.push(pkt);
          } else {
            recentPackets.push(pkt);
            if (recentPackets.length > 200) {
              recentPackets.shift();
            }
          }
        }),
      );

      for (let step = 0; step < totalOps; step++) {
        const pIdx = Math.floor(rand() * peers.length);
        const store = peers[pIdx]!;
        const blocks = store.getBlocks();
        const op = rand();

        if (op < 0.08 || blocks.length === 0) {
          const type = BLOCK_TYPES[Math.floor(rand() * BLOCK_TYPES.length)]!;
          store.createBlock(`块${step}`, {
            type,
            attrs:
              type === 'heading'
                ? { level: ((step % 3) + 1) as 1 | 2 | 3 }
                : type === 'task'
                  ? { checked: step % 2 === 0 }
                  : type === 'callout'
                    ? { tone: step % 2 === 0 ? 'info' : 'warning' }
                    : undefined,
            index: Math.floor(rand() * (blocks.length + 1)),
          });
        } else if (op < 0.42) {
          const b = blocks[Math.floor(rand() * blocks.length)]!;
          const offs = graphemeOffsets(b.text);
          const pos = offs[Math.floor(rand() * offs.length)]!;
          const sample = INSERT_SAMPLES[Math.floor(rand() * INSERT_SAMPLES.length)]!;
          store.insertText(b.id, pos, sample);
        } else if (op < 0.56) {
          const b = blocks[Math.floor(rand() * blocks.length)]!;
          const offs = graphemeOffsets(b.text);
          if (offs.length > 2) {
            const sIdx = Math.floor(rand() * (offs.length - 1));
            const maxSpan = Math.min(3, offs.length - 1 - sIdx);
            const eIdx = sIdx + 1 + Math.floor(rand() * maxSpan);
            const start = offs[sIdx]!;
            const end = offs[eIdx]!;
            store.deleteText(b.id, start, end - start);
          }
        } else if (op < 0.72) {
          const b = blocks[Math.floor(rand() * blocks.length)]!;
          const offs = graphemeOffsets(b.text);
          if (offs.length > 2) {
            const sIdx = Math.floor(rand() * (offs.length - 1));
            const eIdx = Math.min(offs.length - 1, sIdx + 1 + Math.floor(rand() * 2));
            const start = offs[sIdx]!;
            const end = offs[eIdx]!;
            const mark = MARKS[Math.floor(rand() * MARKS.length)]!;
            if (rand() < 0.75) {
              store.setMark(
                b.id,
                start,
                end,
                mark,
                mark === 'entity' ? `char:p${pIdx}` : true,
              );
            } else {
              store.unsetMark(b.id, start, end, mark);
            }
          }
        } else if (op < 0.78) {
          const b = blocks[Math.floor(rand() * blocks.length)]!;
          const type = BLOCK_TYPES[Math.floor(rand() * BLOCK_TYPES.length)]!;
          store.setBlockType(
            b.id,
            type,
            type === 'heading' ? { level: ((step % 3) + 1) as 1 | 2 | 3 } : undefined,
          );
        } else if (op < 0.86 && blocks.length > 1) {
          const b = blocks[Math.floor(rand() * blocks.length)]!;
          const to = Math.floor(rand() * blocks.length);
          store.moveBlock(b.id, to);
        } else if (op < 0.9 && blocks.length > 2) {
          const b = blocks[Math.floor(rand() * blocks.length)]!;
          store.deleteBlock(b.id);
        } else if (op < 0.95) {
          if (store.undo()) undoCount++;
        } else {
          if (store.redo()) redoCount++;
        }

        // Simulate out-of-order and duplicate packet delivery
        if (step % 40 === 0 && recentPackets.length > 0) {
          const target = peers[Math.floor(rand() * peers.length)]!;
          const batchSize = Math.min(8, recentPackets.length);
          for (let j = 0; j < batchSize; j++) {
            const pick = recentPackets[Math.floor(rand() * recentPackets.length)]!;
            target.importUpdate(pick);
            deliveredPackets++;
            if (rand() < 0.25) {
              target.importUpdate(pick);
              duplicatePackets++;
            }
          }
        }

        // Periodically drain temporarily dropped packets
        if (step % 250 === 0 && droppedQueue.length > 0) {
          const drainCount = Math.min(40, droppedQueue.length);
          for (let j = 0; j < drainCount; j++) {
            const pkt = droppedQueue.shift()!;
            const target = peers[Math.floor(rand() * peers.length)]!;
            target.importUpdate(pkt);
            deliveredPackets++;
          }
        }
      }

      for (const unsub of unsubs) unsub();

      // Flush remaining delayed packets before final anti-entropy snapshot sync
      const delayedFlushed = droppedQueue.length;
      for (const pkt of droppedQueue) {
        peers[Math.floor(rand() * peers.length)]!.importUpdate(pkt);
      }

      // Final full anti-entropy sync across all 5 peers
      const snaps = peers.map((p) => p.exportSnapshot());
      for (const p of peers) {
        for (const s of snaps) {
          p.importUpdate(s);
        }
      }

      const refMd = editors[0]!.toAnchoredMarkdown();
      const refBlocks = canonicalizeBlocks(peers[0]!.getBlocks());

      for (const b of peers[0]!.getBlocks()) {
        expect(LONE_SURROGATE_RE.test(b.text)).toBe(false);
      }

      for (let i = 1; i < peers.length; i++) {
        expect(editors[i]!.toAnchoredMarkdown()).toBe(refMd);
        expect(canonicalizeBlocks(peers[i]!.getBlocks())).toEqual(refBlocks);
      }

      console.log(
        '[CHAOS-METRICS]',
        JSON.stringify({
          peers: peers.length,
          operations: totalOps,
          finalBlocks: refBlocks.length,
          undoCount,
          redoCount,
          deliveredPackets,
          duplicatePackets,
          capturedLocalPackets,
          delayedFlushed,
        }),
      );
    },
  );
});
