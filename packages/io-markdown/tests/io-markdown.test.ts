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
});
