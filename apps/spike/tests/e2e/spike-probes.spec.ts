import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';

const METRICS_FILE = path.resolve(process.cwd(), 'test-results/spike-metrics.json');

function recordMetric(browserName: string, key: string, value: unknown) {
  fs.mkdirSync(path.dirname(METRICS_FILE), { recursive: true });
  let data: Record<string, Record<string, unknown>> = {};
  if (fs.existsSync(METRICS_FILE)) {
    try {
      data = JSON.parse(fs.readFileSync(METRICS_FILE, 'utf8'));
    } catch {
      data = {};
    }
  }
  data[browserName] ??= {};
  data[browserName][key] = value;
  fs.writeFileSync(METRICS_FILE, JSON.stringify(data, null, 2));
}

test('Stage 0 probes across browser engine', async ({ page, browserName }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__cadratSpike));

  const caps = await page.evaluate(() => window.__cadratSpike!.capabilities);
  recordMetric(browserName, 'capabilities', caps);
  recordMetric(browserName, 'userAgent', await page.evaluate(() => navigator.userAgent));

  // Verify core modern web baseline capabilities
  expect(caps.plaintextOnly).toBe(true);
  expect(caps.customHighlight).toBe(true);

  // --- Probe 1: Cross-block hybrid selection, zero DOM mutations, delete & undo ---
  await page.evaluate(() => {
    window.__cadratSpike!.switchTab('probe1');
    window.__cadratSpike!.probe1.reset();
    window.__cadratSpike!.probe1.resetSelectionMutationCount();
  });

  // Real pointer drag across distinct plaintext-only blocks (block 1 -> block 3)
  const b1 = page.locator('#p1-surface .block-editable').nth(1);
  const b3 = page.locator('#p1-surface .block-editable').nth(3);
  const box1 = (await b1.boundingBox())!;
  const box3 = (await b3.boundingBox())!;
  await page.mouse.move(box1.x + 24, box1.y + box1.height / 2);
  await page.mouse.down();
  await page.mouse.move(box3.x + 80, box3.y + box3.height / 2, { steps: 5 });
  await page.mouse.up();

  const dragSel = await page.evaluate(() => window.__cadratSpike!.probe1.getVirtualSelection());
  const dragMutations = await page.evaluate(() => window.__cadratSpike!.probe1.getSelectionMutationCount());
  expect(dragSel?.active).toBe(true);
  expect(dragSel!.endBlockIdx).toBeGreaterThan(dragSel!.startBlockIdx);
  expect(dragMutations).toBe(0);

  // Backspace deletes cross-block selection and merges into fewer blocks
  const countBeforeDelete = await page.evaluate(() => window.__cadratSpike!.probe1.getBlocks().length);
  await page.keyboard.press('Backspace');
  const countAfterDelete = await page.evaluate(() => window.__cadratSpike!.probe1.getBlocks().length);
  expect(countAfterDelete).toBeLessThan(countBeforeDelete);

  // Undo restores original block count
  await page.evaluate(() => window.__cadratSpike!.probe1.undo());
  const countAfterUndo = await page.evaluate(() => window.__cadratSpike!.probe1.getBlocks().length);
  expect(countAfterUndo).toBe(countBeforeDelete);

  // Shift+ArrowDown transition from block 1 into block 2
  await page.evaluate(() => {
    window.__cadratSpike!.probe1.reset();
    window.__cadratSpike!.probe1.resetSelectionMutationCount();
  });
  await page.locator('#p1-surface .block-editable').nth(1).click();
  await page.keyboard.press('Shift+ArrowDown');
  const kbSel = await page.evaluate(() => window.__cadratSpike!.probe1.getVirtualSelection());
  expect(kbSel?.active).toBe(true);
  expect(kbSel!.endBlockIdx).toBeGreaterThanOrEqual(kbSel!.startBlockIdx + 1);

  recordMetric(browserName, 'probe1', {
    dragSelectionBlocks: `${dragSel!.startBlockIdx}->${dragSel!.endBlockIdx}`,
    selectionDomMutations: dragMutations,
    countBeforeDelete,
    countAfterDelete,
    countAfterUndo,
    shiftArrowCrossBlock: kbSel?.active ?? false,
  });

  // --- Probe 2: CJK IME Isolation Sandbox + Concurrent Loro CRDT edits ---
  await page.evaluate(() => window.__cadratSpike!.switchTab('probe2'));
  const imeRes = await page.evaluate(() => window.__cadratSpike!.probe2.runAutomatedImeStress());
  recordMetric(browserName, 'probe2', imeRes);
  expect(imeRes.composingBlockDomMutationsDuringIme).toBe(0);
  expect(imeRes.remoteEditsAppliedDuringIme).toBe(5);
  expect(imeRes.exactMatch).toBe(true);

  // --- Probe 3: CSS Custom Highlight API 1,000-block stress test ---
  await page.evaluate(() => window.__cadratSpike!.switchTab('probe3'));
  await page.waitForTimeout(150); // Allow IntersectionObserver initial pass
  const highlightRes = await page.evaluate(() => window.__cadratSpike!.probe3.runStress(90));
  recordMetric(browserName, 'probe3', highlightRes);
  expect(highlightRes.customHighlightSupported).toBe(true);
  expect(highlightRes.totalBlocks).toBe(1000);
  expect(highlightRes.domMutationsDuringStress).toBe(0);
  expect(highlightRes.visibleBlocksCount).toBeLessThan(highlightRes.totalBlocks);
  expect(highlightRes.totalStaticRangesPerFrame).toBeGreaterThan(0);

  // --- Probe 4: AI Proposal Rebase, Conflict Detection, Reject Zero-Pollution ---
  await page.evaluate(() => window.__cadratSpike!.switchTab('probe4'));
  const tokMetrics = await page.evaluate(() => window.__cadratSpike!.probe4.getTokenMetrics());
  const scenA = await page.evaluate(() => window.__cadratSpike!.probe4.runScenarioA());
  const scenB = await page.evaluate(() => window.__cadratSpike!.probe4.runScenarioB());
  const scenC = await page.evaluate(() => window.__cadratSpike!.probe4.runScenarioC());
  recordMetric(browserName, 'probe4', { tokMetrics, scenA, scenB, scenC });

  expect(tokMetrics.charReductionPct).toBeGreaterThanOrEqual(50);
  expect(tokMetrics.tokenReductionPct).toBeGreaterThanOrEqual(50);
  expect(scenA.passed).toBe(true);
  expect(scenB.passed).toBe(true);
  expect(scenC.passed).toBe(true);
});
