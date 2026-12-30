import type { BlockId } from '@cadrat/core';
import {
  buildStaticRangesForBlock,
  collectTextNodes,
  supportsCustomHighlights,
  type TextNodeEntry,
} from './dom-utils.js';

export type HighlightLayerName =
  | 'cadrat-search'
  | 'cadrat-lint-warn'
  | 'cadrat-lint-error'
  | 'cadrat-remote-sel'
  | 'cadrat-ai-diff-del'
  | 'cadrat-selection';

export interface HighlightSpan {
  blockId: BlockId;
  start: number;
  end: number;
}

export const HIGHLIGHT_PRIORITIES: Record<HighlightLayerName, number> = {
  'cadrat-search': 10,
  'cadrat-lint-warn': 20,
  'cadrat-lint-error': 30,
  'cadrat-remote-sel': 40,
  'cadrat-ai-diff-del': 50,
  'cadrat-selection': 100,
};

/**
 * Viewport-scoped CSS Custom Highlight API manager with cached TreeWalker text nodes
 * and requestAnimationFrame coalescing. Zero DOM text-node mutations or splits.
 */
export class HighlightLayerManager {
  private readonly supported: boolean;
  private readonly highlights = new Map<HighlightLayerName, Highlight>();
  private readonly layerSpans = new Map<HighlightLayerName, HighlightSpan[]>();
  private readonly blockEls = new Map<BlockId, HTMLElement>();
  private readonly textCache = new Map<BlockId, TextNodeEntry[]>();
  private readonly visibleBlocks = new Set<BlockId>();
  private readonly observer: IntersectionObserver | null;
  private rafPending = false;

  constructor(root: HTMLElement | null = null) {
    this.supported = supportsCustomHighlights();
    this.observer =
      typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(
            (entries) => {
              let changed = false;
              for (const entry of entries) {
                const blockId = (entry.target as HTMLElement).dataset.blockId;
                if (!blockId) continue;
                if (entry.isIntersecting) {
                  if (!this.visibleBlocks.has(blockId)) {
                    this.visibleBlocks.add(blockId);
                    changed = true;
                  }
                } else if (this.visibleBlocks.delete(blockId)) {
                  changed = true;
                }
              }
              if (changed) this.scheduleFlush();
            },
            { root, rootMargin: '250px 0px' },
          )
        : null;
  }

  isSupported(): boolean {
    return this.supported;
  }

  registerBlock(blockId: BlockId, editableEl: HTMLElement): void {
    const prev = this.blockEls.get(blockId);
    if (prev && prev !== editableEl) {
      this.observer?.unobserve(prev);
    }
    this.blockEls.set(blockId, editableEl);
    this.textCache.delete(blockId);
    this.visibleBlocks.add(blockId);
    this.observer?.observe(editableEl);
  }

  invalidateBlock(blockId: BlockId): void {
    this.textCache.delete(blockId);
  }

  unregisterBlock(blockId: BlockId): void {
    const el = this.blockEls.get(blockId);
    if (el) this.observer?.unobserve(el);
    this.blockEls.delete(blockId);
    this.textCache.delete(blockId);
    this.visibleBlocks.delete(blockId);
  }

  setLayer(layer: HighlightLayerName, spans: HighlightSpan[], immediate = false): void {
    this.layerSpans.set(layer, spans);
    if (immediate) {
      this.flushLayer(layer);
    } else {
      this.scheduleFlush();
    }
  }

  clearLayer(layer: HighlightLayerName): void {
    this.layerSpans.delete(layer);
    if (!this.supported) return;
    this.highlights.get(layer)?.clear();
    CSS.highlights.delete(layer);
  }

  scheduleFlush(): void {
    if (!this.supported || this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.flushAll();
    });
  }

  flushAll(): void {
    if (!this.supported) return;
    for (const layer of this.layerSpans.keys()) {
      this.flushLayer(layer);
    }
  }

  private getTextEntries(blockId: BlockId): TextNodeEntry[] {
    let cached = this.textCache.get(blockId);
    if (!cached) {
      const el = this.blockEls.get(blockId);
      if (!el) return [];
      cached = collectTextNodes(el);
      this.textCache.set(blockId, cached);
    }
    return cached;
  }

  private flushLayer(layer: HighlightLayerName): void {
    if (!this.supported) return;
    const spans = this.layerSpans.get(layer) ?? [];
    if (spans.length === 0) {
      this.highlights.get(layer)?.clear();
      CSS.highlights.delete(layer);
      return;
    }

    const ranges: StaticRange[] = [];
    for (const span of spans) {
      if (this.observer && !this.visibleBlocks.has(span.blockId)) continue;
      ranges.push(...buildStaticRangesForBlock(this.getTextEntries(span.blockId), span.start, span.end));
    }

    let highlight = this.highlights.get(layer);
    if (!highlight) {
      highlight = new Highlight();
      highlight.priority = HIGHLIGHT_PRIORITIES[layer];
      this.highlights.set(layer, highlight);
    } else {
      highlight.clear();
    }
    for (const r of ranges) {
      highlight.add(r);
    }
    if (ranges.length === 0) {
      CSS.highlights.delete(layer);
    } else {
      CSS.highlights.set(layer, highlight);
    }
  }

  destroy(): void {
    this.observer?.disconnect();
    if (this.supported) {
      for (const layer of this.highlights.keys()) {
        CSS.highlights.delete(layer);
      }
    }
    this.highlights.clear();
    this.layerSpans.clear();
    this.blockEls.clear();
    this.textCache.clear();
    this.visibleBlocks.clear();
  }
}
