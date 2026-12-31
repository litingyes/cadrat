import { expect, test } from '@playwright/test';

interface WorkspaceWorkbenchHandle {
  editor: {
    getBlocks: () => { id: string; type: string; text: string }[];
    getDiagnostics: () => { ruleId: string; message: string }[];
    undo: () => boolean;
  };
  store: {
    createBlock: (text: string) => string;
  };
  shadowBus: {
    getSnapshot: () => {
      state: { items: { jade?: { owner: string } } };
      pendingDiffs: { id: string; entityType: string; field: string }[];
    };
    acceptStateDiff: (id: string) => boolean;
  };
  switchChapter: (id: 'ch37' | 'ch38') => Promise<void>;
  resetDemo: () => Promise<void>;
}

type WsWin = { __cadratWorkbench?: WorkspaceWorkbenchHandle };

test('Stage 7 multi-chapter shared FictionBible and surgical external Markdown reconciliation', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/playground');
  await page.waitForFunction(() => Boolean((window as unknown as WsWin).__cadratWorkbench), undefined, {
    timeout: 15_000,
  });
  await page.evaluate(() => (window as unknown as WsWin).__cadratWorkbench!.resetDemo());

  // 1. Accept jade ownership transfer in Chapter 37 -> shared Bible carries into Chapter 38
  await page.evaluate(() => {
    (window as unknown as WsWin).__cadratWorkbench!.store.createBlock('林渊将青玉佩交给了苏晚照。');
  });
  await page.waitForFunction(
    () =>
      (window as unknown as WsWin).__cadratWorkbench!.shadowBus
        .getSnapshot()
        .pendingDiffs.some((d) => d.entityType === 'item' && d.field === 'owner'),
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const bus = (window as unknown as WsWin).__cadratWorkbench!.shadowBus;
    const diff = bus.getSnapshot().pendingDiffs.find((d) => d.entityType === 'item' && d.field === 'owner')!;
    bus.acceptStateDiff(diff.id);
  });

  await page.locator('[data-chapter-id="ch38"]').click();
  await page.waitForFunction(
    () =>
      (window as unknown as WsWin).__cadratWorkbench!.editor
        .getBlocks()
        .some((b) => b.text.includes('第三十八章 城南暗桩')),
    undefined,
    { timeout: 10_000 },
  );
  await page.waitForFunction(
    () =>
      (window as unknown as WsWin).__cadratWorkbench!.editor
        .getDiagnostics()
        .some((d) => d.ruleId === 'fiction/item-owner-contradiction'),
    undefined,
    { timeout: 10_000 },
  );

  // 2. External Markdown surgical drift reconciliation preserves untouched Block IDs and supports 1-step Undo
  const beforeBlocks = await page.evaluate(
    () => (window as unknown as WsWin).__cadratWorkbench!.editor.getBlocks(),
  );
  const headingIdBefore = beforeBlocks[0]!.id;
  const lastIdBefore = beforeBlocks[beforeBlocks.length - 1]!.id;

  await page.locator('[data-testid="load-current-md"]').click();
  const curMd = await page.locator('[data-testid="reconcile-md-input"]').inputValue();
  const editedMd = curMd.replace(
    '苏晚照推开后窗，冷风卷入半截熄灭的线香。',
    '苏晚照推开后窗，外面已是一片漆黑。',
  );
  await page.locator('[data-testid="reconcile-md-input"]').fill(editedMd);
  await expect(page.locator('[data-testid="drift-status"]')).toContainText('检测到外部变更');

  await page.locator('[data-testid="reconcile-import"]').click();
  await expect(page.locator('[data-testid="reconcile-report"]')).toContainText('更新 1');

  const afterBlocks = await page.evaluate(
    () => (window as unknown as WsWin).__cadratWorkbench!.editor.getBlocks(),
  );
  expect(afterBlocks[0]!.id).toBe(headingIdBefore);
  expect(afterBlocks[afterBlocks.length - 1]!.id).toBe(lastIdBefore);
  expect(afterBlocks.some((b) => b.text.includes('外面已是一片漆黑'))).toBe(true);

  await page.evaluate(() => (window as unknown as WsWin).__cadratWorkbench!.editor.undo());
  const undoBlocks = await page.evaluate(
    () => (window as unknown as WsWin).__cadratWorkbench!.editor.getBlocks(),
  );
  expect(undoBlocks.some((b) => b.text.includes('半截熄灭的线香'))).toBe(true);

  expect(errors).toEqual([]);
});
