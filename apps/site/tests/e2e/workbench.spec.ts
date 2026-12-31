import { expect, test } from '@playwright/test';

interface WorkbenchHandle {
  editor: {
    getBlocks: () => { id: string; type: string; text: string }[];
    getDiagnostics: () => { ruleId: string; severity: string }[];
    setSearchQuery: (q: string) => void;
    undo: () => boolean;
  };
  store: {
    createBlock: (text: string, options?: { type?: string; index?: number }) => string;
  };
  shadowBus: {
    getSnapshot: () => {
      state: { characters: { linyuan?: { status: string } } };
      pendingDiffs: { id: string; field: string }[];
    };
    acceptStateDiff: (id: string) => boolean;
  };
  flushSave: () => Promise<void>;
  resetDemo: () => Promise<void>;
  loadLongNovel: (count?: number) => void;
  getMountedBlockCount: () => number;
}

declare global {
  interface Window {
    __cadratWorkbench?: WorkbenchHandle;
  }
}

test('Stage 3 Fiction Workbench end-to-end across engines', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/playground');
  await page.waitForFunction(() => Boolean(window.__cadratWorkbench), undefined, { timeout: 15_000 });
  await page.evaluate(() => window.__cadratWorkbench!.resetDemo());

  // 1. Wait for real Web Worker ShadowStateBus diagnostics
  await page.waitForFunction(
    () =>
      window.__cadratWorkbench!.editor
        .getDiagnostics()
        .some((d) => d.ruleId === 'fiction/injury-contradiction'),
    undefined,
    { timeout: 10_000 },
  );
  const rules = await page.evaluate(() =>
    window.__cadratWorkbench!.editor.getDiagnostics().map((d) => d.ruleId),
  );
  expect(rules).toContain('fiction/injury-contradiction');
  expect(rules).toContain('fiction/knowledge-leak');

  // 2. Entity hover inspector shows canonical FictionBible state
  await page.locator('.cadrat-entity[data-entity="char:linyuan"]').first().hover();
  await expect(page.locator('.wb-tooltip')).toContainText('左肩暗伤');

  // 2.5 One-click Diagnostic Quick-Fix -> Inline Patch Proposal Accept -> clears knowledge leak -> Undo restores it
  await page.locator('[data-quickfix-rule="fiction/knowledge-leak"]').first().click();
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').waitFor({ state: 'visible' });
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').click();
  await page.waitForFunction(
    () =>
      !window.__cadratWorkbench!.editor
        .getDiagnostics()
        .some((d) => d.ruleId === 'fiction/knowledge-leak'),
    undefined,
    { timeout: 10_000 },
  );
  await page.evaluate(() => window.__cadratWorkbench!.editor.undo());
  await page.waitForFunction(
    () =>
      window.__cadratWorkbench!.editor
        .getDiagnostics()
        .some((d) => d.ruleId === 'fiction/knowledge-leak'),
    undefined,
    { timeout: 10_000 },
  );

  // 3. Scene Beat expansion streams multi-block block_patch -> Accept -> single-step Undo
  const beatCountBefore = await page.evaluate(() => window.__cadratWorkbench!.editor.getBlocks().length);
  await page.locator('.wb-beat-btn').first().click();
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').waitFor({ state: 'visible' });
  await page.locator('.wb-proposal-host .cadrat-proposal-btn.accept').click();
  const beatCountAfter = await page.evaluate(() => window.__cadratWorkbench!.editor.getBlocks().length);
  expect(beatCountAfter).toBe(beatCountBefore + 1);

  await page.evaluate(() => window.__cadratWorkbench!.editor.undo());
  const beatCountUndo = await page.evaluate(() => window.__cadratWorkbench!.editor.getBlocks().length);
  expect(beatCountUndo).toBe(beatCountBefore);

  // 4. Web Worker forward StateDiffProposal -> Accept clears injury contradiction
  await page.evaluate(() => {
    window.__cadratWorkbench!.store.createBlock('林渊调息三日，左肩暗伤终于痊愈。');
  });
  await page.waitForFunction(
    () => window.__cadratWorkbench!.shadowBus.getSnapshot().pendingDiffs.length > 0,
    undefined,
    { timeout: 10_000 },
  );
  await page.locator('[data-diff-id] button.primary').first().click();
  await page.waitForFunction(
    () =>
      window.__cadratWorkbench!.shadowBus.getSnapshot().state.characters.linyuan?.status ===
        'healthy' &&
      !window.__cadratWorkbench!.editor
        .getDiagnostics()
        .some((d) => d.ruleId === 'fiction/injury-contradiction'),
    undefined,
    { timeout: 10_000 },
  );

  // 5. Local-First IndexedDB persistence across full page reload
  await page.evaluate(async () => {
    window.__cadratWorkbench!.store.createBlock('持久化检验段落_OK');
    await window.__cadratWorkbench!.flushSave();
  });
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__cadratWorkbench), undefined, { timeout: 15_000 });
  const reloadedState = await page.evaluate(() => ({
    hasMarker: window.__cadratWorkbench!.editor
      .getBlocks()
      .some((b) => b.text.includes('持久化检验段落_OK')),
    status: window.__cadratWorkbench!.shadowBus.getSnapshot().state.characters.linyuan?.status,
  }));
  expect(reloadedState.hasMarker).toBe(true);
  expect(reloadedState.status).toBe('healthy');

  // 6. 1,500-block (~60,000-char) virtual windowing keeps mounted DOM bounded (<= 80)
  //    and search highlight produces 0 DOM mutations inside .cadrat-surface.
  await page.evaluate(() => window.__cadratWorkbench!.loadLongNovel(1500));
  await page.waitForFunction(() => window.__cadratWorkbench!.editor.getBlocks().length === 1500);
  await page.waitForTimeout(120);
  const windowStats = await page.evaluate(async () => {
    const surface = document.querySelector('.cadrat-surface')!;
    let mutations = 0;
    const obs = new MutationObserver((recs) => {
      mutations += recs.length;
    });
    obs.observe(surface, { childList: true, subtree: true, characterData: true });
    window.__cadratWorkbench!.editor.setSearchQuery('苏晚照');
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    mutations += obs.takeRecords().length;
    obs.disconnect();
    return {
      totalBlocks: window.__cadratWorkbench!.editor.getBlocks().length,
      mountedDomBlocks: document.querySelectorAll('.cadrat-block-row').length,
      mutations,
    };
  });
  expect(windowStats.totalBlocks).toBe(1500);
  expect(windowStats.mountedDomBlocks).toBeGreaterThan(0);
  expect(windowStats.mountedDomBlocks).toBeLessThanOrEqual(80);
  expect(windowStats.mutations).toBe(0);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});

test('Unified site navigation links home, docs, and Playground cleanly', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/');
  await page.getByRole('link', { name: /Open Playground|Playground/i }).first().click();
  await page.waitForURL(/\/playground$/);
  await page.waitForFunction(() => Boolean(window.__cadratWorkbench), undefined, { timeout: 15_000 });

  await page.goto('/guide/getting-started');
  await expect(page.getByRole('heading', { name: 'Getting Started' })).toBeVisible();

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
