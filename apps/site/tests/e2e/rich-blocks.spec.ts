import { expect, test } from '@playwright/test';

interface RichBlocksWorkbenchHandle {
  editor: {
    getBlocks: () => {
      id: string;
      parentId?: string;
      depth?: number;
      type: string;
      attrs: Record<string, unknown>;
      text: string;
    }[];
    setHeading: (id: string, level: 1 | 2 | 3 | 4 | 5 | 6) => void;
    setBlockAlign: (id: string, align: 'left' | 'center' | 'right' | 'justify' | null) => void;
    toggleMark: (
      id: string,
      start: number,
      end: number,
      mark: 'bold' | 'italic' | 'strike' | 'underline' | 'code' | 'highlight' | 'subscript' | 'superscript',
    ) => boolean;
    setTextColor: (id: string, start: number, end: number, color: string | null) => void;
    setSearchQuery: (q: string) => void;
    insertDivider: (afterId?: string) => { dividerId: string; nextBlockId: string };
    insertImage: (afterId: string | undefined, attrs: { src: string; alt?: string; caption?: string }) => string;
    insertTable: (afterId: string | undefined, opts?: { rows?: number; cols?: number; headerRow?: boolean }) => string;
    insertDetails: (
      afterId: string | undefined,
      summary?: string,
      opts?: { open?: boolean; initialChildText?: string },
    ) => { detailsId: string; childId: string };
    insertCallout: (afterId: string | undefined, text?: string, tone?: 'info' | 'warning' | 'tip' | 'danger' | 'note') => string;
    insertMath: (afterId: string | undefined, formula?: string) => string;
    insertEmbed: (
      afterId: string | undefined,
      attrs: { src: string; kind?: 'video' | 'audio' | 'embed' | 'bookmark'; title?: string },
    ) => string;
    insertBlockAfter: (afterId: string, opts: { type?: string; attrs?: Record<string, unknown>; text?: string }) => string;
    undo: () => boolean;
  };
  store: {
    createBlock: (text: string, opts?: { type?: string; attrs?: Record<string, unknown> }) => string;
    getText: (id: string) => string;
  };
  getView: () => {
    focusBlock: (blockId: string, offset?: number) => void;
    setSelection: (blockId: string, start: number, end: number) => void;
  } | null;
  resetDemo: () => Promise<void>;
}

type RichWin = { __cadratWorkbench?: RichBlocksWorkbenchHandle };

test('Tiptap-parity built-in blocks, inline marks, nesting, table, and details across engines', async ({
  page,
}) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/playground');
  await page.waitForFunction(() => Boolean((window as unknown as RichWin).__cadratWorkbench), undefined, {
    timeout: 15_000,
  });
  await page.evaluate(() => (window as unknown as RichWin).__cadratWorkbench!.resetDemo());

  // 1. Insert & verify all core built-in blocks + inline marks
  const ids = await page.evaluate(() => {
    const wb = (window as unknown as RichWin).__cadratWorkbench!;
    const lastId = wb.editor.getBlocks()[wb.editor.getBlocks().length - 1]!.id;

    const h4 = wb.editor.insertBlockAfter(lastId, { type: 'heading', attrs: { level: 4 }, text: 'Heading 4' });
    wb.editor.setBlockAlign(h4, 'center');

    const pMarks = wb.editor.insertBlockAfter(h4, { type: 'paragraph', text: 'ABCDEFGHIJ' });
    wb.editor.toggleMark(pMarks, 0, 1, 'bold');
    wb.editor.toggleMark(pMarks, 1, 2, 'italic');
    wb.editor.toggleMark(pMarks, 2, 3, 'strike');
    wb.editor.toggleMark(pMarks, 3, 4, 'underline');
    wb.editor.toggleMark(pMarks, 4, 5, 'code');
    wb.editor.toggleMark(pMarks, 5, 6, 'highlight');
    wb.editor.toggleMark(pMarks, 6, 7, 'subscript');
    wb.editor.toggleMark(pMarks, 7, 8, 'superscript');
    wb.editor.setTextColor(pMarks, 8, 9, '#dc2626');

    const bullet1 = wb.editor.insertBlockAfter(pMarks, { type: 'bullet', text: 'Parent item' });
    const bullet2 = wb.editor.insertBlockAfter(bullet1, { type: 'bullet', text: 'Child item' });
    const codeId = wb.editor.insertBlockAfter(bullet2, { type: 'code', attrs: { language: 'ts' }, text: 'const a = 1;' });
    const { dividerId } = wb.editor.insertDivider(codeId);
    const imgId = wb.editor.insertImage(dividerId, {
      src: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0sAAAAASUVORK5CYII=',
      alt: 'Pixel',
      caption: 'Tiny PNG',
    });
    const tblId = wb.editor.insertTable(imgId, { rows: 2, cols: 2, headerRow: true });
    const { detailsId, childId } = wb.editor.insertDetails(tblId, 'Fold title', {
      open: true,
      initialChildText: 'Secret line',
    });
    const calloutId = wb.editor.insertCallout(detailsId, 'Danger note', 'danger');
    const mathId = wb.editor.insertMath(calloutId, 'E = mc^2');
    const embedId = wb.editor.insertEmbed(mathId, {
      kind: 'bookmark',
      src: 'https://cadrat.dev',
      title: 'Cadrat Site',
    });
    return { h4, pMarks, bullet1, bullet2, codeId, dividerId, imgId, tblId, detailsId, childId, calloutId, mathId, embedId };
  });

  // Verify semantic inline mark tags
  const marksRow = page.locator(`.cadrat-block-row[data-block-id="${ids.pMarks}"] .cadrat-editable`);
  await expect(marksRow.locator('strong')).toHaveText('A');
  await expect(marksRow.locator('em')).toHaveText('B');
  await expect(marksRow.locator('s')).toHaveText('C');
  await expect(marksRow.locator('u')).toHaveText('D');
  await expect(marksRow.locator('code')).toHaveText('E');
  await expect(marksRow.locator('mark')).toHaveText('F');
  await expect(marksRow.locator('sub')).toHaveText('G');
  await expect(marksRow.locator('sup')).toHaveText('H');
  await expect(marksRow.locator('.cadrat-color')).toHaveText('I');

  // Verify H4 alignment, divider <hr>, image <img>, callout tone, math badge, embed bookmark
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.h4}"] .cadrat-editable`)).toHaveAttribute('data-level', '4');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.h4}"] .cadrat-editable`)).toHaveAttribute('data-align', 'center');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.dividerId}"] hr`)).toBeVisible();
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.imgId}"] img`)).toBeVisible();
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.calloutId}"]`)).toHaveAttribute('data-tone', 'danger');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.mathId}"] .cadrat-math-badge`)).toHaveText('TeX');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.embedId}"] a.cadrat-embed-bookmark`)).toBeVisible();

  // 2. Tab / Shift+Tab indents & outdents list item
  await page.evaluate((bid) => (window as unknown as RichWin).__cadratWorkbench!.getView()?.focusBlock(bid, 0), ids.bullet2);
  await page.keyboard.press('Tab');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.bullet2}"]`)).toHaveAttribute('data-depth', '1');
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.bullet2}"]`)).toHaveAttribute('data-depth', '0');

  // 3. Shift+Enter inserts hard break without splitting paragraph
  const blocksBeforeHardBreak = await page.evaluate(() => (window as unknown as RichWin).__cadratWorkbench!.editor.getBlocks().length);
  await page.evaluate((bid) => (window as unknown as RichWin).__cadratWorkbench!.getView()?.focusBlock(bid, 1), ids.pMarks);
  await page.keyboard.press('Shift+Enter');
  const afterHardBreak = await page.evaluate((bid) => ({
    count: (window as unknown as RichWin).__cadratWorkbench!.editor.getBlocks().length,
    text: (window as unknown as RichWin).__cadratWorkbench!.store.getText(bid),
  }), ids.pMarks);
  expect(afterHardBreak.count).toBe(blocksBeforeHardBreak);
  expect(afterHardBreak.text).toContain('\n');

  // 4. Enter inside code block inserts newline; Ctrl+Enter exits to paragraph
  await page.evaluate((bid) => (window as unknown as RichWin).__cadratWorkbench!.getView()?.focusBlock(bid, 12), ids.codeId);
  await page.keyboard.press('Enter');
  const codeText = await page.evaluate((bid) => (window as unknown as RichWin).__cadratWorkbench!.store.getText(bid), ids.codeId);
  expect(codeText).toContain('\n');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
  const blocksAfterCodeExit = await page.evaluate(() => (window as unknown as RichWin).__cadratWorkbench!.editor.getBlocks().length);
  expect(blocksAfterCodeExit).toBe(blocksBeforeHardBreak + 1);

  // 5. Table cell edit, Tab on last cell auto-adds a row, + Col, Header toggle, Undo
  const tblRow = page.locator(`.cadrat-block-row[data-block-id="${ids.tblId}"]`);
  const lastCell = tblRow.locator('.cadrat-table-cell-editor[data-row="1"][data-col="1"]');
  await lastCell.click();
  await page.keyboard.type('Last');
  await page.keyboard.press('Tab');
  await expect(tblRow.locator('tr')).toHaveCount(3);
  await tblRow.getByRole('button', { name: '+ Col' }).click();
  await expect(tblRow.locator('thead th')).toHaveCount(3);
  await tblRow.getByRole('button', { name: 'Header' }).click();
  await expect(tblRow.locator('thead')).toHaveCount(0);

  // 6. Details toggle collapses and expands nested child block
  const detailsRow = page.locator(`.cadrat-block-row[data-block-id="${ids.detailsId}"]`);
  const childRow = page.locator(`.cadrat-block-row[data-block-id="${ids.childId}"]`);
  await expect(childRow).toBeVisible();
  await detailsRow.locator('.cadrat-details-toggle').click();
  await expect(detailsRow.locator('.cadrat-details-toggle')).toHaveAttribute('aria-expanded', 'false');
  await expect(childRow).toHaveCount(0);
  await detailsRow.locator('.cadrat-details-toggle').click();
  await expect(childRow).toBeVisible();

  // 7. Divider Enter inserts paragraph below; Backspace deletes divider
  const divBox = page.locator(`.cadrat-block-row[data-block-id="${ids.dividerId}"] .cadrat-divider-box`);
  await divBox.focus();
  await page.keyboard.press('Backspace');
  await expect(page.locator(`.cadrat-block-row[data-block-id="${ids.dividerId}"]`)).toHaveCount(0);

  // 8. CSS.highlights search produces 0 DOM mutations inside .cadrat-surface even with rich blocks mounted
  const mutations = await page.evaluate(async () => {
    const surface = document.querySelector('.cadrat-surface')!;
    let count = 0;
    const obs = new MutationObserver((recs) => {
      count += recs.length;
    });
    obs.observe(surface, { childList: true, subtree: true, characterData: true });
    (window as unknown as RichWin).__cadratWorkbench!.editor.setSearchQuery('Danger');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    count += obs.takeRecords().length;
    obs.disconnect();
    return count;
  });
  expect(mutations).toBe(0);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
