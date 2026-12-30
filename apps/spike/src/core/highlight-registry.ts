export type HighlightLayerName =
  | 'cadrat-search'
  | 'cadrat-lint-warn'
  | 'cadrat-lint-error'
  | 'cadrat-remote-sel'
  | 'cadrat-ai-diff-del'
  | 'cadrat-selection';

export interface OffsetRange {
  blockId: string;
  start: number;
  end: number;
}

export interface TextNodeEntry {
  node: Text;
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

export function supportsCustomHighlights(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    typeof Highlight !== 'undefined' &&
    typeof StaticRange !== 'undefined'
  );
}

export function collectTextNodes(container: HTMLElement): TextNodeEntry[] {
  const entries: TextNodeEntry[] = [];
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  let cursor = 0;
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const len = textNode.data.length;
    if (len > 0) {
      entries.push({ node: textNode, start: cursor, end: cursor + len });
      cursor += len;
    }
    current = walker.nextNode();
  }
  return entries;
}

export function resolveDomPoint(
  entries: TextNodeEntry[],
  offset: number,
  preferEnd = false,
): { node: Text; offset: number } | null {
  if (entries.length === 0) return null;
  const clamped = Math.max(0, offset);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (preferEnd) {
      if (clamped <= entry.end) {
        return {
          node: entry.node,
          offset: Math.max(0, Math.min(entry.node.data.length, clamped - entry.start)),
        };
      }
    } else if (clamped < entry.end || i === entries.length - 1) {
      return {
        node: entry.node,
        offset: Math.max(0, Math.min(entry.node.data.length, clamped - entry.start)),
      };
    }
  }

  const last = entries[entries.length - 1]!;
  return { node: last.node, offset: last.node.data.length };
}

export function getDomOffsetInContainer(
  container: HTMLElement,
  targetNode: Node,
  targetOffset: number,
): number {
  const range = document.createRange();
  try {
    range.setStart(container, 0);
    range.setEnd(targetNode, targetOffset);
    return range.toString().length;
  } catch {
    return 0;
  }
}

export function setCaretInContainer(container: HTMLElement, offset: number): boolean {
  const entries = collectTextNodes(container);
  const sel = window.getSelection();
  if (!sel) return false;

  const range = document.createRange();
  if (entries.length === 0) {
    range.setStart(container, 0);
    range.collapse(true);
  } else {
    const point = resolveDomPoint(entries, offset, true);
    if (!point) return false;
    range.setStart(point.node, point.offset);
    range.collapse(true);
  }
  sel.removeAllRanges();
  sel.addRange(range);
  return true;
}

export function buildStaticRangesForBlock(
  entries: TextNodeEntry[],
  start: number,
  end: number,
): StaticRange[] {
  if (entries.length === 0) return [];
  const totalLen = entries[entries.length - 1]!.end;
  const s = Math.max(0, Math.min(totalLen, start));
  const e = Math.max(s, Math.min(totalLen, end));
  if (s === e) return [];

  const startPt = resolveDomPoint(entries, s, false);
  const endPt = resolveDomPoint(entries, e, true);
  if (!startPt || !endPt) return [];

  try {
    return [
      new StaticRange({
        startContainer: startPt.node,
        startOffset: startPt.offset,
        endContainer: endPt.node,
        endOffset: endPt.offset,
      }),
    ];
  } catch {
    return [];
  }
}

export class HighlightRegistryManager {
  private readonly layers = new Map<HighlightLayerName, Highlight>();
  private readonly supported: boolean;

  constructor() {
    this.supported = supportsCustomHighlights();
  }

  isSupported(): boolean {
    return this.supported;
  }

  setLayerRanges(layer: HighlightLayerName, ranges: AbstractRange[]): void {
    if (!this.supported) return;
    let highlight = this.layers.get(layer);
    if (!highlight) {
      highlight = new Highlight();
      highlight.priority = HIGHLIGHT_PRIORITIES[layer];
      this.layers.set(layer, highlight);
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

  clearLayer(layer: HighlightLayerName): void {
    if (!this.supported) return;
    const highlight = this.layers.get(layer);
    if (highlight) {
      highlight.clear();
    }
    CSS.highlights.delete(layer);
  }

  clearAllManaged(): void {
    if (!this.supported) return;
    for (const layer of this.layers.keys()) {
      CSS.highlights.delete(layer);
    }
    this.layers.clear();
  }
}
