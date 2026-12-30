import type { TableCellAlign, TableCellData, TableData } from './types.js';

export function createDefaultTableData(rows = 3, cols = 3, headerRow = true): TableData {
  const rCount = Math.max(1, Math.floor(rows));
  const cCount = Math.max(1, Math.floor(cols));
  return {
    rows: Array.from({ length: rCount }, () =>
      Array.from({ length: cCount }, () => ({ text: '' })),
    ),
    headerRow,
    colAligns: Array.from({ length: cCount }, () => null),
  };
}

export function normalizeTableData(raw?: TableData): TableData {
  if (!raw || !Array.isArray(raw.rows) || raw.rows.length === 0) {
    return createDefaultTableData(1, 1, raw?.headerRow ?? true);
  }
  let maxCols = 1;
  for (const row of raw.rows) {
    if (Array.isArray(row) && row.length > maxCols) {
      maxCols = row.length;
    }
  }
  const rows: TableCellData[][] = raw.rows.map((row) =>
    Array.from({ length: maxCols }, (_, cIdx) => {
      const cell = Array.isArray(row) ? row[cIdx] : undefined;
      const out: TableCellData = { text: typeof cell?.text === 'string' ? cell.text : '' };
      if (typeof cell?.colspan === 'number' && cell.colspan > 1) out.colspan = cell.colspan;
      if (typeof cell?.rowspan === 'number' && cell.rowspan > 1) out.rowspan = cell.rowspan;
      return out;
    }),
  );
  const colAligns: TableCellAlign[] = Array.from({ length: maxCols }, (_, cIdx) => {
    const a = raw.colAligns?.[cIdx];
    return a === 'left' || a === 'center' || a === 'right' ? a : null;
  });
  return {
    rows,
    headerRow: raw.headerRow !== false,
    colAligns,
  };
}

export function tableDataToPlainText(table: TableData): string {
  return normalizeTableData(table)
    .rows.map((row) => row.map((cell) => cell.text).join('\t'))
    .join('\n');
}

function escapeGfmCell(text: string): string {
  return text.replace(/\r/g, '').replace(/\|/g, '\\|').replace(/\n/g, '<br>');
}

function unescapeGfmCell(raw: string): string {
  return raw.trim().replace(/<br\s*\/?>/gi, '\n').replace(/\\\|/g, '|');
}

function splitGfmRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);

  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      buf += '\\|';
      i++;
    } else if (ch === '|') {
      cells.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  cells.push(buf);
  return cells;
}

function formatGfmAlignSep(align: TableCellAlign): string {
  switch (align) {
    case 'left':
      return ':---';
    case 'center':
      return ':---:';
    case 'right':
      return '---:';
    default:
      return '---';
  }
}

export function serializeTableToGfm(table: TableData): string {
  const norm = normalizeTableData(table);
  const aligns = norm.colAligns ?? [];
  const lines: string[] = [];
  const first = norm.rows[0]!;
  lines.push(`| ${first.map((c) => escapeGfmCell(c.text)).join(' | ')} |`);
  lines.push(`| ${first.map((_, idx) => formatGfmAlignSep(aligns[idx] ?? null)).join(' | ')} |`);
  for (let i = 1; i < norm.rows.length; i++) {
    lines.push(`| ${norm.rows[i]!.map((c) => escapeGfmCell(c.text)).join(' | ')} |`);
  }
  return lines.join('\n');
}

const GFM_SEP_CELL_RE = /^:?-{3,}:?$/;

export function isGfmTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitGfmRow(trimmed).map((c) => c.trim());
  if (cells.length === 0) return false;
  if (cells.length === 1 && !trimmed.includes('|')) return false;
  return cells.every((c) => GFM_SEP_CELL_RE.test(c));
}

export function parseGfmTableLines(lines: string[]): TableData | null {
  const nonEmpty = lines.map((l) => l.trim()).filter((l) => l.length > 0);
  if (nonEmpty.length < 2) return null;
  const headerLine = nonEmpty[0]!;
  const sepLine = nonEmpty[1]!;
  if (!headerLine.includes('|') || !isGfmTableSeparator(sepLine)) return null;

  const sepCells = splitGfmRow(sepLine).map((c) => c.trim());
  const colAligns: TableCellAlign[] = sepCells.map((c) => {
    const left = c.startsWith(':');
    const right = c.endsWith(':');
    if (left && right) return 'center';
    if (left) return 'left';
    if (right) return 'right';
    return null;
  });

  const headerCells = splitGfmRow(headerLine).map((c) => ({ text: unescapeGfmCell(c) }));
  const rows: TableCellData[][] = [headerCells];
  for (let i = 2; i < nonEmpty.length; i++) {
    const line = nonEmpty[i]!;
    if (!line.includes('|')) break;
    rows.push(splitGfmRow(line).map((c) => ({ text: unescapeGfmCell(c) })));
  }

  return normalizeTableData({ rows, headerRow: true, colAligns });
}

export function setTableCellValue(
  table: TableData,
  row: number,
  col: number,
  text: string,
): TableData {
  const norm = normalizeTableData(table);
  if (row < 0 || row >= norm.rows.length || col < 0 || col >= norm.rows[0]!.length) {
    return norm;
  }
  const rows = norm.rows.map((r, rIdx) =>
    rIdx === row ? r.map((c, cIdx) => (cIdx === col ? { ...c, text } : c)) : r,
  );
  return { ...norm, rows };
}

export function insertTableRow(table: TableData, index?: number): TableData {
  const norm = normalizeTableData(table);
  const colCount = norm.rows[0]!.length;
  const at =
    index === undefined ? norm.rows.length : Math.max(0, Math.min(norm.rows.length, index));
  const emptyRow: TableCellData[] = Array.from({ length: colCount }, () => ({ text: '' }));
  const rows = [...norm.rows.slice(0, at), emptyRow, ...norm.rows.slice(at)];
  return { ...norm, rows };
}

export function removeTableRow(table: TableData, index: number): TableData {
  const norm = normalizeTableData(table);
  if (norm.rows.length <= 1) return norm;
  const at = Math.max(0, Math.min(norm.rows.length - 1, index));
  const rows = norm.rows.filter((_, idx) => idx !== at);
  return { ...norm, rows };
}

export function insertTableColumn(table: TableData, index?: number): TableData {
  const norm = normalizeTableData(table);
  const colCount = norm.rows[0]!.length;
  const at = index === undefined ? colCount : Math.max(0, Math.min(colCount, index));
  const rows = norm.rows.map((r) => [...r.slice(0, at), { text: '' }, ...r.slice(at)]);
  const aligns = norm.colAligns ?? [];
  const colAligns = [...aligns.slice(0, at), null, ...aligns.slice(at)];
  return { ...norm, rows, colAligns };
}

export function removeTableColumn(table: TableData, index: number): TableData {
  const norm = normalizeTableData(table);
  const colCount = norm.rows[0]!.length;
  if (colCount <= 1) return norm;
  const at = Math.max(0, Math.min(colCount - 1, index));
  const rows = norm.rows.map((r) => r.filter((_, idx) => idx !== at));
  const colAligns = (norm.colAligns ?? []).filter((_, idx) => idx !== at);
  return { ...norm, rows, colAligns };
}

export function setTableColumnAlignment(
  table: TableData,
  col: number,
  align: TableCellAlign,
): TableData {
  const norm = normalizeTableData(table);
  const colAligns = [...(norm.colAligns ?? [])];
  if (col < 0 || col >= colAligns.length) return norm;
  colAligns[col] = align;
  return { ...norm, colAligns };
}

export function toggleTableHeader(table: TableData): TableData {
  const norm = normalizeTableData(table);
  return { ...norm, headerRow: !norm.headerRow };
}
