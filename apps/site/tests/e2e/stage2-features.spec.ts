import { expect, test } from '@playwright/test';

interface Stage2DemoHandle {
  editor: {
    getBlocks: () => { id: string; text: string; runs: { text: string; marks?: Record<string, unknown> }[] }[];
    getDiagnostics: () => { ruleId: string; severity: string }[];
    undo: () => boolean;
    store: {
      createBlock: (text: string, options?: { index?: number }) => string;
      insertText: (blockId: string, offset: number, text: string) => void;
      replaceRange: (blockId: string, start: number, end: number, text: string) => void;
      getFrontier: () => unknown;
    };
  };
  view: {
    focusBlock: (blockId: string, offset: number) => void;
    setSelection: (blockId: string, start: number, end: number) => void;
  };
  proposals: {
    startInlinePatch: (p: {
      blockId: string;
      startOffset: number;
      endOffset: number;
      reason: string;
      provenance: { source: string; promptSummary: string };
    }) => { id: string };
    appendChunk: (id: string, chunk: string) => void;
    finishStreaming: (id: string) => { status: string; rebased: boolean };
    accept: (id: string) => unknown;
    reject: (id: string) => unknown;
    get: (id: string) => { status: string; rebased: boolean } | undefined;
  };
  shadowBus: {
    getSnapshot: () => {
      state: { characters: { linyuan?: { status: string } } };
      pendingDiffs: { id: string; field: string }[];
    };
    acceptStateDiff: (id: string) => boolean;
  };
  presenceA: {
    apply: (bytes: Uint8Array) => void;
  };
  presenceB: {
    setLocalPresence: (s: {
      name: string;
      color: string;
      blockId: string;
      anchorOffset: number;
      focusOffset: number;
    }) => void;
    encodeAll: () => Uint8Array;
  };
  triggerPasteHtml: (html: string) => boolean;
  getLastSlash: () => { blockId: string; query: string } | null;
}

type Stage2Win = { __cadratDemo?: Stage2DemoHandle };

test('Stage 2 features work end-to-end inside <cadrat-editor> across engines', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/demo');
  await page.waitForFunction(() => Boolean((window as unknown as Stage2Win).__cadratDemo), undefined, { timeout: 15_000 });

  // 1. Custom Element mounted in Light DOM
  const customElCount = await page.locator('cadrat-editor').count();
  expect(customElCount).toBe(1);

  // 2. Dirty HTML paste sanitizes scripts/javascript links, handles Google Docs <b style="font-weight:normal">, undoes in 1 step
  const pasteRes = await page.evaluate(() => {
    const d = (window as unknown as Stage2Win).__cadratDemo!;
    const blocksBefore = d.editor.getBlocks().length;
    const target = d.editor.getBlocks()[1]!;
    d.view.focusBlock(target.id, target.text.length);
    const dirtyHtml = `<script>window.__xss=1</script><b style="font-weight:normal"><p>清洗<strong>粗体</strong><code>代码</code><a href="javascript:alert(1)">坏链</a></p></b>`;
    d.triggerPasteHtml(dirtyHtml);
    const after = d.editor.getBlocks()[1]!;
    const text = after.text;
    const boldRun = after.runs.find((r) => r.text === '粗体')?.marks?.bold === true;
    const codeRun = after.runs.find((r) => r.text === '代码')?.marks?.code === true;
    const badLink = after.runs.find((r) => r.text === '坏链')?.marks?.link;
    const normalRunBold = after.runs.find((r) => r.text.includes('清洗'))?.marks?.bold;
    const xss = (window as unknown as Record<string, unknown>).__xss;
    d.editor.undo();
    return { blocksBefore, blocksAfterUndo: d.editor.getBlocks().length, text, boldRun, codeRun, badLink, normalRunBold, xss };
  });
  expect(pasteRes.xss).toBeUndefined();
  expect(pasteRes.text).toContain('清洗粗体代码坏链');
  expect(pasteRes.boldRun).toBe(true);
  expect(pasteRes.codeRun).toBe(true);
  expect(pasteRes.badLink).toBeUndefined();
  expect(pasteRes.normalRunBold).toBeFalsy();
  expect(pasteRes.blocksAfterUndo).toBe(pasteRes.blocksBefore);

  // 3. Peer B Ephemeral Presence + AI Proposal Streaming Produce 0 DOM Mutations inside .cadrat-surface
  const zeroDomCheck = await page.evaluate(async () => {
    const surface = document.querySelector('.cadrat-surface')!;
    let mutations = 0;
    const obs = new MutationObserver((recs) => {
      mutations += recs.length;
    });
    obs.observe(surface, { childList: true, subtree: true, characterData: true });

    const d = (window as unknown as Stage2Win).__cadratDemo!;
    const b1 = d.editor.getBlocks()[1]!;
    d.presenceB.setLocalPresence({
      name: '苏晚照',
      color: '#6d28d9',
      blockId: b1.id,
      anchorOffset: 2,
      focusOffset: 10,
    });
    d.presenceA.apply(d.presenceB.encodeAll());

    const frontBefore = JSON.stringify(d.editor.store.getFrontier());
    const p = d.proposals.startInlinePatch({
      blockId: b1.id,
      startOffset: b1.text.indexOf('微微发烫'),
      endOffset: b1.text.indexOf('微微发烫') + 4,
      reason: '感官润色',
      provenance: { source: 'ai-draft', promptSummary: 'test' },
    });
    d.proposals.appendChunk(p.id, '滚烫异常');
    const frontDuring = JSON.stringify(d.editor.store.getFrontier());
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    mutations += obs.takeRecords().length;
    obs.disconnect();

    return { mutations, untouched: frontBefore === frontDuring, proposalId: p.id, blockId: b1.id };
  });
  expect(zeroDomCheck.mutations).toBe(0);
  expect(zeroDomCheck.untouched).toBe(true);

  // Verify Proposal widget rendered OUTSIDE .cadrat-surface
  await expect(page.locator(`.demo-proposal-host [data-proposal-id="${zeroDomCheck.proposalId}"]`)).toBeVisible();

  // Rebase on non-overlapping prefix edit & single-step Undo on Accept
  const rebaseRes = await page.evaluate(({ proposalId, blockId }) => {
    const d = (window as unknown as Stage2Win).__cadratDemo!;
    d.editor.store.insertText(blockId, 0, '【批注】');
    const ready = d.proposals.finishStreaming(proposalId);
    const beforeAccept = d.editor.getBlocks().find((b) => b.id === blockId)!.text;
    d.proposals.accept(proposalId);
    const afterAccept = d.editor.getBlocks().find((b) => b.id === blockId)!.text;
    d.editor.undo();
    const afterUndo = d.editor.getBlocks().find((b) => b.id === blockId)!.text;
    return { status: ready.status, rebased: ready.rebased, beforeAccept, afterAccept, afterUndo };
  }, { proposalId: zeroDomCheck.proposalId, blockId: zeroDomCheck.blockId });
  expect(rebaseRes.status).toBe('ready');
  expect(rebaseRes.rebased).toBe(true);
  expect(rebaseRes.afterAccept).toContain('滚烫异常');
  expect(rebaseRes.afterUndo).toBe(rebaseRes.beforeAccept);

  // 4. Shadow State Fiction Continuity Loop: error exists -> plot heals -> StateDiff Accept clears error!
  const beforeHealHasErr = await page.evaluate(() =>
    (window as unknown as Stage2Win).__cadratDemo!.editor.getDiagnostics().some((d) => d.ruleId === 'fiction/injury-contradiction'),
  );
  expect(beforeHealHasErr).toBe(true);

  await page.evaluate(() => {
    const d = (window as unknown as Stage2Win).__cadratDemo!;
    d.editor.store.createBlock('林渊调息三日，左肩暗伤终于痊愈。');
  });
  const afterHealPlot = await page.evaluate(() => {
    const d = (window as unknown as Stage2Win).__cadratDemo!;
    const pending = d.shadowBus.getSnapshot().pendingDiffs;
    const heal = pending.find((x) => x.field === 'status');
    if (heal) d.shadowBus.acceptStateDiff(heal.id);
    return {
      foundHealDiff: Boolean(heal),
      status: d.shadowBus.getSnapshot().state.characters.linyuan?.status,
      hasErrAfter: d.editor.getDiagnostics().some((x) => x.ruleId === 'fiction/injury-contradiction'),
    };
  });
  expect(afterHealPlot.foundHealDiff).toBe(true);
  expect(afterHealPlot.status).toBe('healthy');
  expect(afterHealPlot.hasErrAfter).toBe(false);

  // 5. Headless Slash Trigger ("/")
  await page.evaluate(() => {
    const d = (window as unknown as Stage2Win).__cadratDemo!;
    const id = d.editor.store.createBlock('');
    d.view.focusBlock(id, 0);
  });
  await page.keyboard.insertText('/');
  await page.keyboard.insertText('b');
  const slash = await page.evaluate(() => (window as unknown as Stage2Win).__cadratDemo!.getLastSlash());
  expect(slash?.query).toBe('b');

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
