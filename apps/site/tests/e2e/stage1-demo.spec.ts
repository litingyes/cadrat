import { expect, test } from '@playwright/test';

interface DemoHandle {
  editor: {
    getBlocks: () => { id: string; shortId: string; type: string; text: string; attrs: Record<string, unknown> }[];
    setSearchQuery: (q: string) => void;
    setDiagnostics: (d: unknown[]) => void;
    toAnchoredMarkdown: () => string;
    moveBlock: (id: string, idx: number) => void;
    undo: () => boolean;
    redo: () => boolean;
    deleteCrossBlockRange: (a: string, ao: number, b: string, bo: number) => void;
  };
  view: {
    setSelection: (blockId: string, start: number, end: number) => void;
    toggleMarkOnSelection: (mark: 'bold' | 'italic' | 'code') => boolean;
    focusBlock: (blockId: string, offset: number) => void;
  };
  capabilities: { customHighlight: boolean; moveBefore: boolean };
  getPeerBMarkdown: () => string;
  refreshPanels: () => void;
}

type Stage1Win = { __cadratDemo?: DemoHandle };

test('Stage 1 LiveDemo runs end-to-end across browser engines', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/demo');
  await page.waitForFunction(() => Boolean((window as unknown as Stage1Win).__cadratDemo), undefined, { timeout: 15_000 });

  // 1. Capabilities & Peer B initial sync
  const initial = await page.evaluate(() => {
    const d = (window as unknown as Stage1Win).__cadratDemo!;
    return {
      customHighlight: d.capabilities.customHighlight,
      blockCount: d.editor.getBlocks().length,
      peerA: d.editor.toAnchoredMarkdown(),
      peerB: d.getPeerBMarkdown(),
    };
  });
  expect(initial.customHighlight).toBe(true);
  expect(initial.blockCount).toBe(4);
  expect(initial.peerB).toBe(initial.peerA);

  // 2. Inline formatting: bold & code render structural <strong> and <code>
  await page.evaluate(() => {
    const d = (window as unknown as Stage1Win).__cadratDemo!;
    const b1 = d.editor.getBlocks()[1]!;
    d.view.setSelection(b1.id, 0, 4);
    d.view.toggleMarkOnSelection('bold');
    d.view.setSelection(b1.id, 5, 7);
    d.view.toggleMarkOnSelection('code');
  });
  await expect(page.locator('.cadrat-editable strong').first()).toHaveText('雨丝斜织');
  await expect(page.locator('.cadrat-editable code').first()).toHaveText('石阶');

  // 3. Split block, type Markdown shortcut "# " -> heading, then test grapheme Backspace on ZWJ emoji
  await page.evaluate(() => {
    const d = (window as unknown as Stage1Win).__cadratDemo!;
    const last = d.editor.getBlocks()[d.editor.getBlocks().length - 1]!;
    d.view.focusBlock(last.id, last.text.length);
  });
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('#');
  await page.keyboard.insertText(' ');
  await page.keyboard.insertText('新章');

  const afterShortcut = await page.evaluate(() => {
    const blocks = (window as unknown as Stage1Win).__cadratDemo!.editor.getBlocks();
    const last = blocks[blocks.length - 1]!;
    return { count: blocks.length, type: last.type, level: last.attrs.level, text: last.text };
  });
  expect(afterShortcut.count).toBe(5);
  expect(afterShortcut.type).toBe('heading');
  expect(afterShortcut.level).toBe(1);
  expect(afterShortcut.text).toBe('新章');

  // Grapheme cluster Backspace on 👨‍👩‍👧‍👦 (11 UTF-16 code units removed in ONE Backspace)
  await page.keyboard.insertText('👨‍👩‍👧‍👦');
  const beforeEmojiBs = await page.evaluate(() => {
    const blocks = (window as unknown as Stage1Win).__cadratDemo!.editor.getBlocks();
    return blocks[blocks.length - 1]!.text;
  });
  expect(beforeEmojiBs).toBe('新章👨‍👩‍👧‍👦');

  await page.keyboard.press('Backspace');
  const afterEmojiBs = await page.evaluate(() => {
    const blocks = (window as unknown as Stage1Win).__cadratDemo!.editor.getBlocks();
    return blocks[blocks.length - 1]!.text;
  });
  expect(afterEmojiBs).toBe('新章');

  // 4. Undo / Redo check
  await page.evaluate(() => (window as unknown as Stage1Win).__cadratDemo!.editor.undo());
  const afterUndo = await page.evaluate(() => {
    const blocks = (window as unknown as Stage1Win).__cadratDemo!.editor.getBlocks();
    return blocks[blocks.length - 1]!.text;
  });
  expect(afterUndo).toBe('新章👨‍👩‍👧‍👦');
  await page.evaluate(() => (window as unknown as Stage1Win).__cadratDemo!.editor.redo());

  // 5. Block move preserves stable Block ID (moveBefore on Chromium/Firefox, insertBefore fallback on WebKit)
  const moveCheck = await page.evaluate(() => {
    const d = (window as unknown as Stage1Win).__cadratDemo!;
    const blocksBefore = d.editor.getBlocks();
    const movedId = blocksBefore[2]!.id;
    d.editor.moveBlock(movedId, 1);
    const blocksAfter = d.editor.getBlocks();
    return {
      movedId,
      newIdx: blocksAfter.findIndex((b) => b.id === movedId),
      domMovedId: document.querySelectorAll('.cadrat-block-row')[1]?.getAttribute('data-block-id'),
    };
  });
  expect(moveCheck.newIdx).toBe(1);
  expect(moveCheck.domMovedId).toBe(moveCheck.movedId);

  // 6. Search highlight + Continuity Linter decorations produce ZERO DOM mutations inside editor surface
  const mutationCount = await page.evaluate(async () => {
    const surface = document.querySelector('.cadrat-surface')!;
    let count = 0;
    const obs = new MutationObserver((records) => {
      count += records.length;
    });
    obs.observe(surface, { childList: true, subtree: true, characterData: true });
    const d = (window as unknown as Stage1Win).__cadratDemo!;
    d.editor.setSearchQuery('林渊');
    d.editor.setSearchQuery('青玉佩');
    d.editor.setSearchQuery('暗伤');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    count += obs.takeRecords().length;
    obs.disconnect();
    return count;
  });
  expect(mutationCount).toBe(0);

  // 7. Peer B converges byte-identically with Peer A after all operations
  const finalSync = await page.evaluate(() => {
    const d = (window as unknown as Stage1Win).__cadratDemo!;
    d.refreshPanels();
    return {
      peerA: d.editor.toAnchoredMarkdown(),
      peerB: d.getPeerBMarkdown(),
    };
  });
  expect(finalSync.peerB).toBe(finalSync.peerA);
  expect(finalSync.peerA).toContain('[b:');

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
