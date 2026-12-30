import type { BlockId } from '@cadrat/core';

export interface VirtualWindowRange {
  startIdx: number;
  endIdx: number;
  paddingTop: number;
  paddingBottom: number;
  totalHeight: number;
}

/**
 * Pure height-prefix window calculator keeping mounted DOM nodes bounded
 * even for 50,000+ character / 1,500+ block documents.
 */
export class VirtualWindowCalculator {
  private readonly heights = new Map<BlockId, number>();

  constructor(
    readonly estimatedRowHeight = 44,
    readonly overscan = 10,
  ) {}

  setHeight(blockId: BlockId, height: number): void {
    if (height > 0 && Number.isFinite(height)) {
      this.heights.set(blockId, height);
    }
  }

  prune(aliveIds: Set<BlockId>): void {
    for (const id of this.heights.keys()) {
      if (!aliveIds.has(id)) {
        this.heights.delete(id);
      }
    }
  }

  getHeight(blockId: BlockId): number {
    return this.heights.get(blockId) ?? this.estimatedRowHeight;
  }

  compute(blockIds: BlockId[], scrollTop: number, viewportHeight: number): VirtualWindowRange {
    const count = blockIds.length;
    if (count === 0) {
      return { startIdx: 0, endIdx: -1, paddingTop: 0, paddingBottom: 0, totalHeight: 0 };
    }

    const safeScrollTop = Math.max(0, scrollTop);
    const safeViewport = Math.max(240, viewportHeight);
    const viewBottom = safeScrollTop + safeViewport;

    let offset = 0;
    let firstVisible = 0;
    let foundStart = false;
    let lastVisible = count - 1;
    let foundEnd = false;
    const prefixOffsets: number[] = new Array(count + 1);
    prefixOffsets[0] = 0;

    for (let i = 0; i < count; i++) {
      const h = this.getHeight(blockIds[i]!);
      const next = offset + h;
      if (!foundStart && next >= safeScrollTop) {
        firstVisible = i;
        foundStart = true;
      }
      if (!foundEnd && offset >= viewBottom) {
        lastVisible = i;
        foundEnd = true;
      }
      offset = next;
      prefixOffsets[i + 1] = offset;
    }

    const startIdx = Math.max(0, firstVisible - this.overscan);
    const endIdx = Math.min(count - 1, (foundEnd ? lastVisible : count - 1) + this.overscan);
    const paddingTop = prefixOffsets[startIdx]!;
    const paddingBottom = Math.max(0, offset - prefixOffsets[endIdx + 1]!);

    return {
      startIdx,
      endIdx,
      paddingTop,
      paddingBottom,
      totalHeight: offset,
    };
  }
}
