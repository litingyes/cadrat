import type { InlineMarkType, InlineMarks, InlineRun } from './types.js';

function cleanMarks(marks?: InlineMarks): InlineMarks | undefined {
  if (!marks) return undefined;
  const out: InlineMarks = {};
  if (marks.bold) out.bold = true;
  if (marks.italic) out.italic = true;
  if (marks.code) out.code = true;
  if (typeof marks.link === 'string' && marks.link.length > 0) out.link = marks.link;
  if (typeof marks.entity === 'string' && marks.entity.length > 0) out.entity = marks.entity;
  return Object.keys(out).length > 0 ? out : undefined;
}

export function marksEqual(a?: InlineMarks, b?: InlineMarks): boolean {
  const ca = cleanMarks(a);
  const cb = cleanMarks(b);
  if (!ca && !cb) return true;
  if (!ca || !cb) return false;
  return (
    Boolean(ca.bold) === Boolean(cb.bold) &&
    Boolean(ca.italic) === Boolean(cb.italic) &&
    Boolean(ca.code) === Boolean(cb.code) &&
    (ca.link ?? undefined) === (cb.link ?? undefined) &&
    (ca.entity ?? undefined) === (cb.entity ?? undefined)
  );
}

/**
 * Drops empty runs, strips falsy mark keys, and coalesces adjacent runs sharing identical marks.
 */
export function normalizeRuns(runs: InlineRun[]): InlineRun[] {
  const out: InlineRun[] = [];
  for (const run of runs) {
    if (run.text.length === 0) continue;
    const marks = cleanMarks(run.marks);
    const prev = out[out.length - 1];
    if (prev && marksEqual(prev.marks, marks)) {
      prev.text += run.text;
    } else if (marks) {
      out.push({ text: run.text, marks });
    } else {
      out.push({ text: run.text });
    }
  }
  return out;
}

/**
 * Returns true if every non-empty character overlapping [start, end) carries `mark`.
 */
export function hasMarkInRange(
  runs: InlineRun[],
  start: number,
  end: number,
  mark: InlineMarkType,
): boolean {
  if (end <= start) return false;
  let cursor = 0;
  let covered = 0;
  for (const run of runs) {
    const rStart = cursor;
    const rEnd = cursor + run.text.length;
    cursor = rEnd;
    const oStart = Math.max(start, rStart);
    const oEnd = Math.min(end, rEnd);
    if (oEnd <= oStart) continue;
    const active = Boolean(run.marks?.[mark]);
    if (!active) return false;
    covered += oEnd - oStart;
  }
  return covered === end - start;
}
