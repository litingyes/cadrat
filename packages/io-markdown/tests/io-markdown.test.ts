import { LoroCadratStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  insertParsedBlocks,
  parseClipboardHtml,
  parseMarkdownToBlocks,
  serializeBlocksToMarkdown,
} from '../src/index';

describe('@cadrat/io-markdown', () => {
  it('sanitizes dirty Google Docs, Word, and XSS clipboard HTML while preserving semantics', () => {
    const dirty = `
      <head><title>junk</title><style>body{color:red}</style></head>
      <script>alert('xss')</script>
      <!-- office comment -->
      <b style="font-weight:normal;" id="docs-internal-guid-1">
        <p style="mso-margin-top-alt:auto">Google Docs <strong>加粗</strong> 与 <code>代码</code> <a href="javascript:alert(1)">危险链接</a> <a href="https://example.com">安全链接</a><o:p></o:p></p>
      </b>
      <h2>小节标题</h2>
      <ul><li>条目一</li><li><input type="checkbox" checked />已完成任务</li></ul>
      <blockquote>引用内容</blockquote>
    `;
    const blocks = parseClipboardHtml(dirty);
    expect(blocks).toHaveLength(5);

    const p0 = blocks[0]!;
    expect(p0.type).toBe('paragraph');
    expect(p0.text).not.toContain('alert');
    expect(p0.text).not.toContain('junk');
    // Google Docs <b style="font-weight:normal"> MUST NOT make the paragraph bold!
    expect(p0.runs.find((r) => r.text.includes('Google Docs'))?.marks?.bold).toBeFalsy();
    expect(p0.runs.find((r) => r.text === '加粗')?.marks?.bold).toBe(true);
    expect(p0.runs.find((r) => r.text === '代码')?.marks?.code).toBe(true);
    expect(p0.runs.find((r) => r.text === '危险链接')?.marks?.link).toBeUndefined();
    expect(p0.runs.find((r) => r.text === '安全链接')?.marks?.link).toBe('https://example.com');

    expect(blocks[1]!.type).toBe('heading');
    expect(blocks[1]!.attrs.level).toBe(2);
    expect(blocks[2]!.type).toBe('bullet');
    expect(blocks[3]!.type).toBe('task');
    expect(blocks[3]!.attrs.checked).toBe(true);
    expect(blocks[4]!.type).toBe('quote');
  });

  it('round-trips clean GFM Markdown without anchor tags', () => {
    const md = [
      '# 第一章 序幕',
      '正文包含 **加粗**、*斜体*、`行内代码` 与 [文档](https://cadrat.dev)。',
      '- 要点一',
      '1. 步骤一',
      '- [x] 已校验',
      '> 引文',
      '```ts\nconst x = 1;\n```',
    ].join('\n\n');

    const parsed = parseMarkdownToBlocks(md);
    expect(parsed.map((b) => b.type)).toEqual([
      'heading',
      'paragraph',
      'bullet',
      'ordered',
      'task',
      'quote',
      'code',
    ]);

    const store = new LoroCadratStore({ peerId: 1n });
    for (const blk of parsed) {
      const id = store.createBlock(blk.text, { type: blk.type, attrs: blk.attrs });
      let cursor = 0;
      for (const r of blk.runs) {
        if (r.marks?.bold) store.setMark(id, cursor, cursor + r.text.length, 'bold', true);
        if (r.marks?.italic) store.setMark(id, cursor, cursor + r.text.length, 'italic', true);
        if (r.marks?.code) store.setMark(id, cursor, cursor + r.text.length, 'code', true);
        if (r.marks?.link) store.setMark(id, cursor, cursor + r.text.length, 'link', r.marks.link);
        cursor += r.text.length;
      }
    }

    const out = serializeBlocksToMarkdown(store.getBlocks());
    expect(out).not.toContain('[b:');
    expect(out).toBe(md);
  });

  it('inserts multi-block parsed paste as 1 atomic Undo transaction', () => {
    const store = new LoroCadratStore({ peerId: 2n });
    const id = store.createBlock('前缀后缀');
    const parsed = parseClipboardHtml('<p><strong>首段</strong></p><p><em>次段</em></p>');

    const res = insertParsedBlocks(store, id, 2, 2, parsed);
    expect(store.getBlocks()).toHaveLength(2);
    expect(store.getText(id)).toBe('前缀首段');
    expect(store.getBlock(id)?.runs.find((r) => r.text === '首段')?.marks?.bold).toBe(true);
    expect(store.getBlocks()[1]!.text).toBe('次段后缀');
    expect(store.getBlocks()[1]!.runs.find((r) => r.text === '次段')?.marks?.italic).toBe(true);
    expect(res.caretOffset).toBe(2);

    // Single Undo restores exact pre-paste state
    expect(store.undo()).toBe(true);
    expect(store.getBlocks()).toHaveLength(1);
    expect(store.getText(id)).toBe('前缀后缀');
  });

  it('round-trips all 14 built-in blocks, nesting, hard breaks, and extended inline marks in GFM Markdown', () => {
    const md = [
      '#### 四级标题',
      '普通段落包含 ~~删除~~、<u>下划线</u>、==高亮==、<sub>2</sub>、<sup>3</sup> 和行内换行\\\n第二行。',
      '- 父项',
      '  - 子项',
      '3. 起始三',
      '4. 第四项',
      '- [x] 完成项',
      '> 引用',
      '```ts\nconst ok = true;\n```',
      '---',
      '![示意图](https://example.com/diagram.png "架构")',
      '| 列A | 列B |\n| :--- | ---: |\n| 左 | 右 |',
      '<details open>\n<summary>展开说明</summary>\n\n内部段落\n\n</details>',
      '> [!TIP] 小技巧',
      '$$\nE = mc^2\n$$',
      '::bookmark[Cadrat](https://cadrat.dev)',
    ].join('\n\n');

    const parsed = parseMarkdownToBlocks(md);
    const store = new LoroCadratStore({ peerId: 9n });
    const firstId = store.createBlock('');
    insertParsedBlocks(store, firstId, 0, 0, parsed);

    const blocks = store.getBlocks();
    expect(blocks.some((b) => b.type === 'heading' && b.attrs.level === 4)).toBe(true);
    expect(blocks.some((b) => b.type === 'divider')).toBe(true);
    expect(blocks.some((b) => b.type === 'image' && b.attrs.title === '架构')).toBe(true);
    expect(blocks.some((b) => b.type === 'table' && b.attrs.table?.colAligns?.[1] === 'right')).toBe(true);
    expect(blocks.some((b) => b.type === 'details' && b.attrs.open === true)).toBe(true);
    expect(blocks.some((b) => b.type === 'callout' && b.attrs.tone === 'tip')).toBe(true);
    expect(blocks.some((b) => b.type === 'math' && b.text === 'E = mc^2')).toBe(true);
    expect(blocks.some((b) => b.type === 'embed' && b.attrs.kind === 'bookmark')).toBe(true);
    expect(blocks.some((b) => b.type === 'ordered' && b.attrs.start === 3)).toBe(true);

    const childBullet = blocks.find((b) => b.text === '子项');
    expect(childBullet?.depth).toBe(1);

    const serialized = serializeBlocksToMarkdown(blocks);
    expect(serialized).toContain('#### 四级标题');
    expect(serialized).toContain('~~删除~~');
    expect(serialized).toContain('<u>下划线</u>');
    expect(serialized).toContain('==高亮==');
    expect(serialized).toContain('<sub>2</sub>');
    expect(serialized).toContain('<sup>3</sup>');
    expect(serialized).toContain('---');
    expect(serialized).toContain('<details open>');
    expect(serialized).toContain('</details>');
    expect(serialized).toContain('> [!TIP] 小技巧');
    expect(serialized).toContain('$$\nE = mc^2\n$$');
    expect(serialized).toContain('::bookmark[Cadrat](https://cadrat.dev)');
  });

  it('sanitizes rich clipboard HTML covering all core blocks, marks, alignment, and XSS vectors', () => {
    const html = `
      <h5 style="text-align:center">标题五</h5>
      <p align="right"><s>删</s><del>除</del><u>线</u><mark style="background-color:#fef08a">亮</mark><sub>2</sub><sup>3</sup><span style="color:#dc2626">红</span><br>下航</p>
      <hr>
      <figure><img src="data:image/svg+xml;base64,PHN2Zz4=" alt="bad"><figcaption>被拒</figcaption></figure>
      <figure><img src="https://example.com/ok.png" alt="ok" width="320"><figcaption>好图</figcaption></figure>
      <table><thead><tr><th align="left">H1</th><th style="text-align:right">H2</th></tr></thead><tbody><tr><td>V1</td><td>V2</td></tr></tbody></table>
      <details open><summary>Fold</summary><p>Inside</p></details>
      <aside data-callout="warning">Warn</aside>
      <div data-type="math">a+b=c</div>
      <video src="https://example.com/v.mp4" title="DemoVideo"></video>
      <audio src="javascript:alert(1)"></audio>
      <ol start="5"><li>Five<ul><li>Nested</li></ul></li></ol>
      <pre><code class="language-rust">fn main() {}</code></pre>
      <iframe src="https://evil.example"></iframe>
    `;
    const parsed = parseClipboardHtml(html);
    expect(parsed.find((b) => b.type === 'heading')?.attrs).toEqual({ level: 5, align: 'center' });
    const p = parsed.find((b) => b.type === 'paragraph')!;
    expect(p.attrs.align).toBe('right');
    expect(p.text).toContain('\n下航');
    expect(p.runs.some((r) => r.marks?.strike)).toBe(true);
    expect(p.runs.some((r) => r.marks?.underline)).toBe(true);
    expect(p.runs.some((r) => r.marks?.highlight === '#fef08a')).toBe(true);
    expect(p.runs.some((r) => r.marks?.subscript)).toBe(true);
    expect(p.runs.some((r) => r.marks?.superscript)).toBe(true);
    expect(p.runs.some((r) => r.marks?.color === '#dc2626')).toBe(true);

    expect(parsed.some((b) => b.type === 'divider')).toBe(true);
    const imgs = parsed.filter((b) => b.type === 'image');
    expect(imgs[0]?.attrs.src).toBe(''); // SVG data URI blocked
    expect(imgs[1]?.attrs.src).toBe('https://example.com/ok.png');
    expect(imgs[1]?.text).toBe('好图');

    const tbl = parsed.find((b) => b.type === 'table');
    expect(tbl?.attrs.table?.headerRow).toBe(true);
    expect(tbl?.attrs.table?.colAligns).toEqual(['left', 'right']);
    expect(tbl?.attrs.table?.rows[1]?.[1]?.text).toBe('V2');

    expect(parsed.find((b) => b.type === 'details')?.text).toBe('Fold');
    expect(parsed.find((b) => b.text === 'Inside')?.depth).toBe(1);
    expect(parsed.find((b) => b.type === 'callout')?.attrs.tone).toBe('warning');
    expect(parsed.find((b) => b.type === 'math')?.text).toBe('a+b=c');

    const embeds = parsed.filter((b) => b.type === 'embed');
    expect(embeds[0]?.attrs.src).toBe('https://example.com/v.mp4');
    expect(embeds[1]?.attrs.src).toBe(''); // javascript: blocked

    expect(parsed.find((b) => b.type === 'ordered')?.attrs.start).toBe(5);
    expect(parsed.find((b) => b.text === 'Nested')?.depth).toBe(1);
    expect(parsed.find((b) => b.type === 'code')?.attrs.language).toBe('rust');
  });
});
