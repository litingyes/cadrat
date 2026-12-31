import { expect, test } from '@playwright/test';

interface SyncWorkbenchHandle {
  editor: {
    getBlocks: () => { id: string; text: string }[];
    undo: () => boolean;
  };
  store: {
    createBlock: (text: string, options?: { type?: string; index?: number }) => string;
    replaceRange: (blockId: string, start: number, end: number, text: string) => void;
    getText: (blockId: string) => string;
  };
  presence: {
    setLocalPresence: (state: {
      name: string;
      color: string;
      blockId: string;
      anchorOffset: number;
      focusOffset: number;
    }) => void;
    getRemotePresences: () => { peerId: string; name: string; blockId: string }[];
  };
  createCheckpoint: (label?: string) => { id: string; label: string };
  restoreCheckpoint: (id: string) => boolean;
  resetDemo: () => Promise<void>;
}

type SyncWin = { __cadratWorkbench?: SyncWorkbenchHandle };

test('Stage 5 multi-tab BroadcastChannel sync, presence, and Frontier time-travel', async ({
  context,
}) => {
  const room = `e2e-sync-${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const page1 = await context.newPage();
  const page2 = await context.newPage();

  const errors: string[] = [];
  for (const p of [page1, page2]) {
    p.on('pageerror', (e) => errors.push(e.message));
  }

  await page1.goto(`/playground?room=${room}`);
  await page1.waitForFunction(() => Boolean((window as unknown as SyncWin).__cadratWorkbench), undefined, {
    timeout: 15_000,
  });
  await page1.evaluate(() => (window as unknown as SyncWin).__cadratWorkbench!.resetDemo());

  await page2.goto(`/playground?room=${room}`);
  await page2.waitForFunction(() => Boolean((window as unknown as SyncWin).__cadratWorkbench), undefined, {
    timeout: 15_000,
  });

  // 1. Live edit in Tab 1 syncs to Tab 2 over BroadcastChannel
  const markerText = `跨标签同步_${Date.now()}`;
  const newBlockId = await page1.evaluate((txt) => {
    return (window as unknown as SyncWin).__cadratWorkbench!.store.createBlock(txt);
  }, markerText);

  await page2.waitForFunction(
    (txt) =>
      (window as unknown as SyncWin).__cadratWorkbench!.editor
        .getBlocks()
        .some((b) => b.text.includes(txt)),
    markerText,
    { timeout: 10_000 },
  );

  // 2. Local presence in Tab 1 broadcasts to Tab 2
  await page1.evaluate((bid) => {
    (window as unknown as SyncWin).__cadratWorkbench!.presence.setLocalPresence({
      name: '林渊-Tab1',
      color: '#2563eb',
      blockId: bid,
      anchorOffset: 0,
      focusOffset: 4,
    });
  }, newBlockId);

  await page2.waitForFunction(
    () =>
      (window as unknown as SyncWin).__cadratWorkbench!.presence
        .getRemotePresences()
        .some((r) => r.name === '林渊-Tab1'),
    undefined,
    { timeout: 10_000 },
  );

  // 3. Frontier checkpoint -> edit -> diff badge shows modified -> restore syncs to Tab 2 -> Undo restores edit
  await page1.locator('[data-testid="create-checkpoint"]').click();
  await page1.evaluate((bid) => {
    const wb = (window as unknown as SyncWin).__cadratWorkbench!;
    wb.store.replaceRange(bid, 0, wb.store.getText(bid).length, '已篡改的内容_TEMP');
  }, newBlockId);

  await expect(page1.locator('[data-checkpoint-diff]').first()).toContainText('~1');
  await page1.locator('[data-restore-checkpoint]').first().click();

  await page1.waitForFunction(
    ({ bid, txt }) =>
      (window as unknown as SyncWin).__cadratWorkbench!.store.getText(bid) === txt,
    { bid: newBlockId, txt: markerText },
    { timeout: 10_000 },
  );
  await page2.waitForFunction(
    ({ bid, txt }) =>
      (window as unknown as SyncWin).__cadratWorkbench!.store.getText(bid) === txt,
    { bid: newBlockId, txt: markerText },
    { timeout: 10_000 },
  );

  await page1.evaluate(() => (window as unknown as SyncWin).__cadratWorkbench!.editor.undo());
  const afterUndo = await page1.evaluate(
    (bid) => (window as unknown as SyncWin).__cadratWorkbench!.store.getText(bid),
    newBlockId,
  );
  expect(afterUndo).toBe('已篡改的内容_TEMP');

  expect(errors).toEqual([]);
  await page1.close();
  await page2.close();
});
