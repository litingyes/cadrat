import { describe, expect, it } from 'vitest';
import {
  CadratEditor,
  CadratSchemaRegistry,
  calloutPlugin,
  clampToGraphemeBoundary,
  detectBlockShortcut,
  hasMarkInRange,
  nextGraphemeBoundary,
  normalizeRuns,
  parseAnchoredMarkdown,
  prevGraphemeBoundary,
  sceneBeatPlugin,
  serializeAnchoredMarkdown,
  splitGraphemes,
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
});
