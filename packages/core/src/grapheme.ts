const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

export function splitGraphemes(text: string): string[] {
  if (text.length === 0) return [];
  if (!graphemeSegmenter) {
    return Array.from(text);
  }
  const out: string[] = [];
  for (const part of graphemeSegmenter.segment(text)) {
    out.push(part.segment);
  }
  return out;
}

function getGraphemeBoundaries(text: string): number[] {
  if (text.length === 0) return [0];
  const boundaries: number[] = [0];
  if (graphemeSegmenter) {
    for (const part of graphemeSegmenter.segment(text)) {
      const end = part.index + part.segment.length;
      if (end > boundaries[boundaries.length - 1]!) {
        boundaries.push(end);
      }
    }
  } else {
    let i = 0;
    while (i < text.length) {
      const code = text.codePointAt(i)!;
      i += code > 0xffff ? 2 : 1;
      boundaries.push(i);
    }
  }
  if (boundaries[boundaries.length - 1] !== text.length) {
    boundaries.push(text.length);
  }
  return boundaries;
}

/**
 * Returns the UTF-16 offset of the grapheme cluster boundary strictly before `offset`.
 */
export function prevGraphemeBoundary(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(text.length, offset));
  if (clamped === 0) return 0;
  const boundaries = getGraphemeBoundaries(text);
  let prev = 0;
  for (const b of boundaries) {
    if (b >= clamped) return prev;
    prev = b;
  }
  return prev;
}

/**
 * Returns the UTF-16 offset of the grapheme cluster boundary strictly after `offset`.
 */
export function nextGraphemeBoundary(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(text.length, offset));
  if (clamped >= text.length) return text.length;
  const boundaries = getGraphemeBoundaries(text);
  for (const b of boundaries) {
    if (b > clamped) return b;
  }
  return text.length;
}

/**
 * Snaps an arbitrary UTF-16 offset to the nearest valid grapheme cluster boundary.
 */
export function clampToGraphemeBoundary(text: string, offset: number): number {
  const clamped = Math.max(0, Math.min(text.length, offset));
  const boundaries = getGraphemeBoundaries(text);
  let prev = 0;
  for (const b of boundaries) {
    if (b === clamped) return b;
    if (b > clamped) {
      return clamped - prev <= b - clamped ? prev : b;
    }
    prev = b;
  }
  return text.length;
}
