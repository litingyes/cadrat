export interface TextNodeEntry {
  node: Text;
  start: number;
  end: number;
}

export function supportsCustomHighlights(): boolean {
  return (
    typeof CSS !== 'undefined' &&
    'highlights' in CSS &&
    typeof Highlight !== 'undefined' &&
    typeof StaticRange !== 'undefined'
  );
}

export function detectPlaintextOnly(): boolean {
  if (typeof document === 'undefined') return false;
  const div = document.createElement('div');
  div.setAttribute('contenteditable', 'plaintext-only');
  return div.contentEditable === 'plaintext-only';
}

export function supportsMoveBefore(): boolean {
  return typeof Element !== 'undefined' && 'moveBefore' in Element.prototype;
}

/**
 * Atomically reparents/moves a DOM node without losing focus or internal state when
 * Element.prototype.moveBefore() is supported, falling back to insertBefore() on Safari/WebKit.
 */
export function moveNodePreservingState(parent: Element, node: Node, before: Node | null): void {
  const movable = parent as Element & {
    moveBefore?: (movedNode: Node, child: Node | null) => void;
  };
  if (
    typeof movable.moveBefore === 'function' &&
    node.isConnected &&
    parent.isConnected &&
    node.getRootNode() === parent.getRootNode()
  ) {
    movable.moveBefore(node, before);
  } else {
    parent.insertBefore(node, before);
  }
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
    const pt = resolveDomPoint(entries, offset, true);
    if (!pt) return false;
    range.setStart(pt.node, pt.offset);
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

export function caretPointFromEvent(
  clientX: number,
  clientY: number,
): { node: Node; offset: number } | null {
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
