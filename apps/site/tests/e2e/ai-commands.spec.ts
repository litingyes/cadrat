import { expect, test } from '@playwright/test';

interface AiWorkbenchHandle {
  editor: {
    getBlocks: () => { id: string; type: string; text: string }[];
    undo: () => boolean;
  };
  store: {
    getText: (id: string) => string;
  };
  getView: () => {
    focusBlock: (id: string, offset: number) => void;
    setSelection: (id: string, start: number, end: number) => void;
  } | null;
  triggerSlash: (cmd: 'continue' | 'callout' | 'scene-beat' | 'heading2' | 'task', blockId?: string) => void;
  startAiStream: (kind: 'continue' | 'rewrite' | 'tighten', blockId: string, start: number, end: number, delayMs?: number) => Promise<void>;
  abortAi: () => void;
  resetDemo: () => Promise<void>;
}

type AiWin = { __cadratWorkbench?: AiWorkbenchHandle };

test('Stage 6 slash menu, selection action bar, BYOK streaming AI, and abort', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('/playground');
  await page.waitForFunction(() => Boolean((window as unknown as AiWin).__cadratWorkbench), undefined, {
    timeout: 15_000,
  });
  await page.evaluate(() => (window as unknown as AiWin).__cadratWorkbench!.resetDemo());

  // 1. Slash menu inserts a callout block
  const countBefore = await page.evaluate(
    () => (window as unknown as AiWin).__cadratWorkbench!.editor.getBlocks().length,
  );
  await page.evaluate(() => {
    const wb = (window as unknown as AiWin).__cadratWorkbench!;
    wb.triggerSlash('callout');
  });
  await page.waitForFunction(
    (expected) => (window as unknown as AiWin).__cadratWorkbench!.editor.getBlocks().length === expected,
    countBefore + 1,
  );

  // 2. AI Continuation (inline_ghost) via Local Demo Provider -> Accept -> 1-step Undo
  const targetId = await page.evaluate(
    () => (window as unknown as AiWin).__cadratWorkbench!.editor.getBlocks()[2]!.id,
  );
  const textBeforeGhost = await page.evaluate(
    (id) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id),
    targetId,
  );
  await page.evaluate(
    (id) => (window as unknown as AiWin).__cadratWorkbench!.triggerSlash('continue', id),
    targetId,
  );
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').waitFor({ state: 'visible' });
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').click();
  await page.waitForFunction(
    ({ id, before }) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id) !== before,
    { id: targetId, before: textBeforeGhost },
  );
  const textAfterGhost = await page.evaluate(
    (id) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id),
    targetId,
  );
  expect(textAfterGhost).toContain('檐角铜铃');

  await page.evaluate(() => (window as unknown as AiWin).__cadratWorkbench!.editor.undo());
  expect(
    await page.evaluate((id) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id), targetId),
  ).toBe(textBeforeGhost);

  // 3. Selection Action Bar "AI 润色" -> inline_patch Accept -> 1-step Undo
  await page.evaluate((id) => {
    (window as unknown as AiWin).__cadratWorkbench!.getView()?.setSelection(id, 0, 8);
  }, targetId);
  await page.locator('[data-testid="selection-bar"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="sel-ai-rewrite"]').click();
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').waitFor({ state: 'visible' });
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').click();
  await page.waitForFunction(
    (id) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id).includes('凝练润色'),
    targetId,
  );
  await page.evaluate(() => (window as unknown as AiWin).__cadratWorkbench!.editor.undo());
  expect(
    await page.evaluate((id) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id), targetId),
  ).toBe(textBeforeGhost);

  // 4. Mid-stream abort button rejects proposal without polluting document
  await page.evaluate((id) => {
    void (window as unknown as AiWin).__cadratWorkbench!.startAiStream('continue', id, 0, 0, 80);
  }, targetId);
  await page.locator('[data-testid="abort-ai"]').waitFor({ state: 'visible' });
  await page.locator('[data-testid="abort-ai"]').click();
  await page.locator('[data-testid="abort-ai"]').waitFor({ state: 'hidden' });
  expect(
    await page.evaluate((id) => (window as unknown as AiWin).__cadratWorkbench!.store.getText(id), targetId),
  ).toBe(textBeforeGhost);

  expect(errors).toEqual([]);
});
