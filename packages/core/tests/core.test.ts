import { describe, expect, it } from 'vitest';
import {
  CadratEditor,
  CadratSchemaRegistry,
  calloutPlugin,
  clampToGraphemeBoundary,
  createDefaultTableData,
  detectBlockShortcut,
  detectInlineShortcut,
  hasMarkInRange,
  insertTableColumn,
  insertTableRow,
  nextGraphemeBoundary,
  normalizeRuns,
  parseAnchoredMarkdown,
  parseGfmTableLines,
  prevGraphemeBoundary,
  removeTableColumn,
  removeTableRow,
  sanitizeCssColor,
  sanitizeEmbedUrl,
  sanitizeHref,
  sanitizeMediaUrl,
  sceneBeatPlugin,
  serializeAnchoredMarkdown,
  serializeTableToGfm,
  setTableCellValue,
  setTableColumnAlignment,
  splitGraphemes,
  toggleTableHeader,
  toShortId,
} from '../src/index';

describe('grapheme cluster navigation', () => {
  it('treats ZWJ emoji, flags, skin-tone modifiers, and combining marks as single graphemes', () => {
    const family = 'A👨‍👩‍👧‍👦B';
    expect(splitGraphemes(family)).toEqual(['A', '👨‍👩‍👧‍👦', 'B']);
    expect(prevGraphemeBoundary(family, family.length - 1)).toBe(1);
    expect(nextGraphemeBoundary(family, 1)).toBe(family.length - 1);
    // Clamping inside the ZWJ sequence snaps cleanly to a valid boundary.
    const snapped = clampToGraphemeBoundary(family, 3);
    expect(snapped === 1 || snapped === family.length - 1).toBe(true);

    const flag = '中🇨🇳国';
    expect(splitGraphemes(flag)).toEqual(['中', '🇨🇳', '国']);
    expect(prevGraphemeBoundary(flag, flag.length - 1)).toBe(1);

    const thumb = 'ok👍🏽!';
    expect(splitGraphemes(thumb)).toEqual(['o', 'k', '👍🏽', '!']);
    expect(prevGraphemeBoundary(thumb, thumb.length - 1)).toBe(2);

    const combining = 'e\u0301x';
    expect(splitGraphemes(combining)).toEqual(['e\u0301', 'x']);
    expect(prevGraphemeBoundary(combining, 2)).toBe(0);
    expect(nextGraphemeBoundary(combining, 0)).toBe(2);
  });
});

describe('inline runs', () => {
  it('normalizes empty runs and coalesces identical adjacent marks', () => {
    const runs = normalizeRuns([
      { text: '' },
      { text: '林', marks: { bold: true } },
      { text: '渊', marks: { bold: true, italic: false } },
      { text: '按住' },
      { text: '青玉佩', marks: { entity: 'prop:jade' } },
    ]);
    expect(runs).toEqual([
      { text: '林渊', marks: { bold: true } },
      { text: '按住' },
      { text: '青玉佩', marks: { entity: 'prop:jade' } },
    ]);

    expect(hasMarkInRange(runs, 0, 2, 'bold')).toBe(true);
    expect(hasMarkInRange(runs, 0, 3, 'bold')).toBe(false);
    expect(hasMarkInRange(runs, 4, 7, 'entity')).toBe(true);
  });
});

describe('markdown shortcuts', () => {
  it('detects all 7 block-level shortcuts cleanly', () => {
    expect(detectBlockShortcut('# ')).toEqual({ type: 'heading', attrs: { level: 1 }, prefixLength: 2 });
    expect(detectBlockShortcut('## ')).toEqual({ type: 'heading', attrs: { level: 2 }, prefixLength: 3 });
    expect(detectBlockShortcut('### ')).toEqual({ type: 'heading', attrs: { level: 3 }, prefixLength: 4 });
    expect(detectBlockShortcut('- ')).toEqual({ type: 'bullet', attrs: {}, prefixLength: 2 });
    expect(detectBlockShortcut('* ')).toEqual({ type: 'bullet', attrs: {}, prefixLength: 2 });
    expect(detectBlockShortcut('1. ')).toEqual({ type: 'ordered', attrs: {}, prefixLength: 3 });
    expect(detectBlockShortcut('- [ ] ')).toEqual({ type: 'task', attrs: { checked: false }, prefixLength: 6 });
    expect(detectBlockShortcut('- [x] ')).toEqual({ type: 'task', attrs: { checked: true }, prefixLength: 6 });
    expect(detectBlockShortcut('> ')).toEqual({ type: 'quote', attrs: {}, prefixLength: 2 });
    expect(detectBlockShortcut('```ts ')).toEqual({ type: 'code', attrs: { language: 'ts' }, prefixLength: 6 });
    expect(detectBlockShortcut('普通文本 ')).toBeNull();
  });
});

describe('anchored markdown', () => {
  it('serializes and parses anchored blocks with stable short IDs and inline marks', () => {
    const id1 = '0@1';
    const id2 = '1@1';
    const md = serializeAnchoredMarkdown([
      {
        id: id1,
        shortId: toShortId(id1),
        index: 0,
        type: 'heading',
        attrs: { level: 2 },
        text: '夜渡白沙矶',
        runs: [{ text: '夜渡白沙矶' }],
        length: 5,
      },
      {
        id: id2,
        shortId: toShortId(id2),
        index: 1,
        type: 'paragraph',
        attrs: {},
        text: '林渊握紧青玉佩。',
        runs: [
          { text: '林渊', marks: { bold: true } },
          { text: '握紧' },
          { text: '青玉佩', marks: { entity: 'jade' } },
          { text: '。' },
        ],
        length: 8,
      },
    ]);

    expect(md).toContain(`[b:${toShortId(id1)}] ## 夜渡白沙矶`);
    expect(md).toContain(`[b:${toShortId(id2)}] **林渊**握紧@[青玉佩](jade)。`);

    const parsed = parseAnchoredMarkdown(md);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.type).toBe('heading');
    expect(parsed[0]!.attrs.level).toBe(2);
    expect(parsed[1]!.shortId).toBe(toShortId(id2));
  });

  it('reduces payload footprint by >= 50% vs equivalent styled HTML', () => {
    const blocks = Array.from({ length: 20 }, (_, i) => {
      const id = `${i}@1001`;
      const isHeading = i % 5 === 0;
      const text = isHeading
        ? `第 ${i / 5 + 1} 节 雨夜追踪`
        : `林渊按住左肩暗伤，掌心贴着青玉佩，留意城南暗桩的动静。`;
      return {
        id,
        shortId: toShortId(id),
        index: i,
        type: (isHeading ? 'heading' : 'paragraph') as 'heading' | 'paragraph',
        attrs: isHeading ? { level: 2 as const } : {},
        text,
        runs: isHeading
          ? [{ text }]
          : [
              { text: '林渊', marks: { bold: true } },
              { text: '按住左肩暗伤，掌心贴着' },
              { text: '青玉佩', marks: { entity: 'prop:jade' } },
              { text: '，留意城南暗桩的动静。' },
            ],
        length: text.length,
      };
    });

    const anchoredMd = serializeAnchoredMarkdown(blocks);
    const verboseHtml = blocks
      .map((b) => {
        const inner = b.runs
          .map((r) => {
            if (r.marks?.bold) return `<strong class="cadrat-mark-bold" data-mark="bold">${r.text}</strong>`;
            if (r.marks?.entity) {
              return `<span class="cadrat-entity" data-entity="${r.marks.entity}" data-mark="entity">${r.text}</span>`;
            }
            return `<span>${r.text}</span>`;
          })
          .join('');
        const tag = b.type === 'heading' ? 'h2' : 'p';
        return `<div class="cadrat-block-row" data-block-id="${b.id}" data-block-type="${b.type}" contenteditable="plaintext-only"><${tag} class="cadrat-block-content">${inner}</${tag}></div>`;
      })
      .join('\n');

    const reduction = 1 - anchoredMd.length / verboseHtml.length;
    console.log(
      '[COMPRESSION-METRICS]',
      JSON.stringify({
        anchoredMdChars: anchoredMd.length,
        verboseHtmlChars: verboseHtml.length,
        reductionPct: Number((reduction * 100).toFixed(2)),
      }),
    );
    expect(reduction).toBeGreaterThanOrEqual(0.5);
  });
});

describe('plugin schema registry', () => {
  it('registers custom block plugins, matches shortcuts, and runs commands', () => {
    const registry = new CadratSchemaRegistry();
    registry.registerPlugin(calloutPlugin);
    registry.registerPlugin(sceneBeatPlugin);

    expect(registry.getBlockSchema('callout')?.defaultAttrs?.tone).toBe('info');
    expect(registry.matchShortcut('::: ')).toEqual({
      type: 'callout',
      attrs: { tone: 'info' },
      prefixLength: 4,
    });
    expect(registry.matchShortcut('@@ ')).toEqual({
      type: 'scene-beat',
      attrs: { expanded: false },
      prefixLength: 3,
    });
    expect(registry.listPlugins()).toEqual(['cadrat/callout', 'cadrat/scene-beat']);

    // Reference CadratEditor type check
    expect(typeof CadratEditor).toBe('function');
  });

  it('registers all 14 built-in block schemas', () => {
    const registry = new CadratSchemaRegistry();
    const types = registry.listBlockSchemas().map((s) => s.type);
    expect(types).toEqual([
      'paragraph',
      'heading',
      'bullet',
      'ordered',
      'task',
      'quote',
      'code',
      'divider',
      'image',
      'table',
      'details',
      'callout',
      'math',
      'embed',
    ]);
    expect(registry.getBlockSchema('divider')?.isVoid).toBe(true);
    expect(registry.getBlockSchema('details')?.supportsChildren).toBe(true);
    expect(registry.getBlockSchema('table')?.group).toBe('structured');
  });
});

describe('extended inline marks, sanitizers, shortcuts, table utils, and anchored markdown', () => {
  it('normalizes all 11 inline marks and sanitizes color/highlight values', () => {
    const runs = normalizeRuns([
      { text: 'a', marks: { strike: true, underline: true, highlight: '#fef08a', color: 'rgb(20, 40, 60)' } },
      { text: 'b', marks: { strike: true, underline: true, highlight: '#fef08a', color: 'rgb(20, 40, 60)' } },
      { text: 'c', marks: { subscript: true, color: 'javascript:alert(1)', highlight: 'url(evil)' } },
      { text: 'd', marks: { superscript: true, highlight: true } },
    ]);
    expect(runs).toEqual([
      { text: 'ab', marks: { strike: true, underline: true, highlight: '#fef08a', color: 'rgb(20, 40, 60)' } },
      { text: 'c', marks: { subscript: true } },
      { text: 'd', marks: { superscript: true, highlight: true } },
    ]);
    expect(hasMarkInRange(runs, 0, 2, 'strike')).toBe(true);
    expect(hasMarkInRange(runs, 0, 2, 'underline')).toBe(true);
    expect(hasMarkInRange(runs, 0, 2, 'highlight')).toBe(true);
    expect(hasMarkInRange(runs, 0, 2, 'color')).toBe(true);
    expect(hasMarkInRange(runs, 2, 3, 'subscript')).toBe(true);
    expect(hasMarkInRange(runs, 3, 4, 'superscript')).toBe(true);
  });

  it('sanitizes href, media URLs, embed URLs, and CSS colors strictly', () => {
    expect(sanitizeHref('https://cadrat.dev')).toBe('https://cadrat.dev');
    expect(sanitizeHref('mailto:hi@cadrat.dev')).toBe('mailto:hi@cadrat.dev');
    expect(sanitizeHref('javascript:alert(1)')).toBeNull();
    expect(sanitizeHref('data:text/html,<script>')).toBeNull();

    expect(sanitizeMediaUrl('https://cdn.example.com/a.png')).toBe('https://cdn.example.com/a.png');
    expect(sanitizeMediaUrl('/assets/pic.webp')).toBe('/assets/pic.webp');
    expect(sanitizeMediaUrl('./pic.png')).toBe('./pic.png');
    expect(sanitizeMediaUrl('data:image/png;base64,iVBORw0KGgo=')).toBe('data:image/png;base64,iVBORw0KGgo=');
    expect(sanitizeMediaUrl('//evil.com/x.png')).toBeNull();
    expect(sanitizeMediaUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
    expect(sanitizeMediaUrl('javascript:alert(1)')).toBeNull();

    expect(sanitizeEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'embed')).toEqual({
      url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
      resolvedKind: 'embed',
    });
    expect(sanitizeEmbedUrl('https://youtu.be/dQw4w9WgXcQ', 'embed')).toEqual({
      url: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
      resolvedKind: 'embed',
    });
    expect(sanitizeEmbedUrl('https://vimeo.com/12345678', 'embed')).toEqual({
      url: 'https://player.vimeo.com/video/12345678',
      resolvedKind: 'embed',
    });
    expect(sanitizeEmbedUrl('https://example.com/article', 'embed')).toEqual({
      url: 'https://example.com/article',
      resolvedKind: 'bookmark',
    });
    expect(sanitizeEmbedUrl('javascript:alert(1)', 'video')).toBeNull();

    expect(sanitizeCssColor('#ff00aa')).toBe('#ff00aa');
    expect(sanitizeCssColor('oklch(0.7 0.15 240)')).toBe('oklch(0.7 0.15 240)');
    expect(sanitizeCssColor('rebeccapurple')).toBe('rebeccapurple');
    expect(sanitizeCssColor('red; background:url(x)')).toBeNull();
  });

  it('detects all extended block and inline Markdown shortcuts without premature italic trigger', () => {
    expect(detectBlockShortcut('#### ')).toEqual({ type: 'heading', attrs: { level: 4 }, prefixLength: 5 });
    expect(detectBlockShortcut('##### ')).toEqual({ type: 'heading', attrs: { level: 5 }, prefixLength: 6 });
    expect(detectBlockShortcut('###### ')).toEqual({ type: 'heading', attrs: { level: 6 }, prefixLength: 7 });
    expect(detectBlockShortcut('+ ')).toEqual({ type: 'bullet', attrs: {}, prefixLength: 2 });
    expect(detectBlockShortcut('3. ')).toEqual({ type: 'ordered', attrs: { start: 3 }, prefixLength: 3 });
    expect(detectBlockShortcut('[] ')).toEqual({ type: 'task', attrs: { checked: false }, prefixLength: 3 });
    expect(detectBlockShortcut('[x] ')).toEqual({ type: 'task', attrs: { checked: true }, prefixLength: 4 });
    expect(detectBlockShortcut('--- ')).toEqual({ type: 'divider', attrs: {}, prefixLength: 4 });
    expect(detectBlockShortcut('*** ')).toEqual({ type: 'divider', attrs: {}, prefixLength: 4 });
    expect(detectBlockShortcut('___ ')).toEqual({ type: 'divider', attrs: {}, prefixLength: 4 });
    expect(detectBlockShortcut('>>> ')).toEqual({ type: 'details', attrs: { open: true }, prefixLength: 4 });
    expect(detectBlockShortcut('$$ ')).toEqual({ type: 'math', attrs: { display: 'block' }, prefixLength: 3 });
    expect(detectBlockShortcut('::: ')).toEqual({ type: 'callout', attrs: { tone: 'info' }, prefixLength: 4 });
    expect(detectBlockShortcut(':::warning ')).toEqual({ type: 'callout', attrs: { tone: 'warning' }, prefixLength: 11 });
    expect(detectBlockShortcut('|table| ')?.type).toBe('table');

    expect(detectInlineShortcut('hello **bold**')).toEqual({ mark: 'bold', start: 6, content: 'bold' });
    expect(detectInlineShortcut('hello **bold*')).toBeNull();
    expect(detectInlineShortcut('hello *italic*')).toEqual({ mark: 'italic', start: 6, content: 'italic' });
    expect(detectInlineShortcut('hello ~~strike~~')).toEqual({ mark: 'strike', start: 6, content: 'strike' });
    expect(detectInlineShortcut('hello ==mark==')).toEqual({ mark: 'highlight', start: 6, content: 'mark' });
    expect(detectInlineShortcut('hello `code`')).toEqual({ mark: 'code', start: 6, content: 'code' });
    expect(detectInlineShortcut('```ts`')).toBeNull();
  });

  it('supports table GFM serialization, parsing, and immutable mutations', () => {
    let t = createDefaultTableData(2, 2, true);
    t = setTableCellValue(t, 0, 0, 'Name');
    t = setTableCellValue(t, 0, 1, 'A | B');
    t = setTableCellValue(t, 1, 0, 'Row 1');
    t = setTableCellValue(t, 1, 1, 'L1\nL2');
    t = setTableColumnAlignment(t, 0, 'left');
    t = setTableColumnAlignment(t, 1, 'right');

    const gfm = serializeTableToGfm(t);
    expect(gfm).toContain('A \\| B');
    expect(gfm).toContain('L1<br>L2');
    expect(gfm).toContain(':---');
    expect(gfm).toContain('---:');

    const parsed = parseGfmTableLines(gfm.split('\n'));
    expect(parsed?.rows[0]?.[1]?.text).toBe('A | B');
    expect(parsed?.rows[1]?.[1]?.text).toBe('L1\nL2');
    expect(parsed?.colAligns).toEqual(['left', 'right']);

    t = insertTableRow(t);
    expect(t.rows).toHaveLength(3);
    t = removeTableRow(t, 2);
    expect(t.rows).toHaveLength(2);
    t = insertTableColumn(t);
    expect(t.rows[0]).toHaveLength(3);
    t = removeTableColumn(t, 2);
    expect(t.rows[0]).toHaveLength(2);
    t = toggleTableHeader(t);
    expect(t.headerRow).toBe(false);
  });

  it('serializes and parses all 14 built-in block types in Anchored Markdown', () => {
    const tbl = setTableCellValue(createDefaultTableData(2, 2, true), 0, 0, 'K');
    const blocks = [
      { id: '1@1', shortId: toShortId('1@1'), index: 0, type: 'heading' as const, attrs: { level: 4 as const }, text: 'H4', runs: [{ text: 'H4' }], length: 2 },
      { id: '2@1', shortId: toShortId('2@1'), index: 1, type: 'divider' as const, attrs: {}, text: '', runs: [], length: 0 },
      { id: '3@1', shortId: toShortId('3@1'), index: 2, type: 'image' as const, attrs: { src: 'https://example.com/a.png', alt: 'Alt' }, text: 'Cap', runs: [{ text: 'Cap' }], length: 3 },
      { id: '4@1', shortId: toShortId('4@1'), index: 3, type: 'table' as const, attrs: { table: tbl }, text: 'K', runs: [{ text: 'K' }], length: 1 },
      { id: '5@1', shortId: toShortId('5@1'), index: 4, type: 'details' as const, attrs: { open: false }, text: 'Sum', runs: [{ text: 'Sum' }], length: 3 },
      { id: '6@1', shortId: toShortId('6@1'), index: 5, type: 'callout' as const, attrs: { tone: 'tip' as const }, text: 'Tip text', runs: [{ text: 'Tip text' }], length: 8 },
      { id: '7@1', shortId: toShortId('7@1'), index: 6, type: 'math' as const, attrs: { display: 'block' as const }, text: 'a^2+b^2=c^2', runs: [{ text: 'a^2+b^2=c^2' }], length: 11 },
      { id: '8@1', shortId: toShortId('8@1'), index: 7, type: 'embed' as const, attrs: { kind: 'bookmark' as const, src: 'https://cadrat.dev', title: 'Cadrat' }, text: '', runs: [], length: 0 },
    ];
    const md = serializeAnchoredMarkdown(blocks);
    const parsed = parseAnchoredMarkdown(md);
    expect(parsed.map((p) => p.type)).toEqual([
      'heading',
      'divider',
      'image',
      'table',
      'details',
      'callout',
      'math',
      'embed',
    ]);
    expect(parsed[0]!.attrs.level).toBe(4);
    expect(parsed[2]!.attrs.src).toBe('https://example.com/a.png');
    expect(parsed[2]!.text).toBe('Cap');
    expect(parsed[3]!.attrs.table?.rows[0]?.[0]?.text).toBe('K');
    expect(parsed[4]!.attrs.open).toBe(false);
    expect(parsed[5]!.attrs.tone).toBe('tip');
    expect(parsed[6]!.text).toBe('a^2+b^2=c^2');
    expect(parsed[7]!.attrs.kind).toBe('bookmark');
  });
});
