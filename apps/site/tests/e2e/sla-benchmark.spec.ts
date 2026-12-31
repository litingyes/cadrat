import { expect, test } from '@playwright/test';

interface BenchmarkWorkbenchHandle {
  editor: {
    getBlocks: () => { id: string; type: string; text: string }[];
    getDiagnostics: () => { blockId: string; ruleId: string; severity: string }[];
    setSearchQuery: (q: string) => void;
    insertText: (blockId: string, start: number, end: number, text: string) => unknown;
    subscribe: (listener: (event: { reason: string }) => void) => () => void;
  };
  store: {
    createBlock: (text: string, options?: { type?: string; index?: number }) => string;
  };
  resetDemo: () => Promise<void>;
  loadLongNovel: (count?: number) => void;
  getMountedBlockCount: () => number;
}

type BenchmarkWindow = {
  __cadratWorkbench?: BenchmarkWorkbenchHandle;
};

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number((sorted[idx] ?? 0).toFixed(2));
}

test('Stage 4 quantitative SLA benchmarks across engines', async ({ page, browserName }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/playground');
  await page.waitForFunction(
    () => Boolean((window as unknown as BenchmarkWindow).__cadratWorkbench),
    undefined,
    { timeout: 15_000 },
  );
  await page.evaluate(() => (window as unknown as BenchmarkWindow).__cadratWorkbench!.resetDemo());

  // Wait for initial Worker analysis to settle before timing SLA 1
  await page.waitForFunction(
    () => (window as unknown as BenchmarkWindow).__cadratWorkbench!.editor.getDiagnostics().length > 0,
    undefined,
    { timeout: 10_000 },
  );

  // SLA 1: Web Worker Shadow State Conflict-to-Diagnostic Latency (<= 300ms)
  const shadowLatencyMs = await page.evaluate(async () => {
    const wb = (window as unknown as BenchmarkWindow).__cadratWorkbench!;
    return new Promise<number>((resolve, reject) => {
      let targetId = '';
      const timer = setTimeout(() => {
        unsub();
        reject(new Error('Shadow Worker diagnostic timed out (> 5000ms)'));
      }, 5_000);
      const t0 = performance.now();
      const unsub = wb.editor.subscribe((ev) => {
        if (ev.reason !== 'diagnostics') return;
        const hit = wb.editor
          .getDiagnostics()
          .some((d) => d.blockId === targetId && d.ruleId === 'fiction/injury-contradiction');
        if (hit) {
          const dt = performance.now() - t0;
          clearTimeout(timer);
          unsub();
          resolve(Number(dt.toFixed(2)));
        }
      });
      targetId = wb.store.createBlock('林渊骤然翻墙疾驰。');
    });
  });

  // SLA 2: 1,500-block (~60k-char) virtual scroll, 0-DOM highlight updates, and input-to-paint latency
  await page.evaluate(() => (window as unknown as BenchmarkWindow).__cadratWorkbench!.loadLongNovel(1500));
  await page.waitForFunction(
    () => (window as unknown as BenchmarkWindow).__cadratWorkbench!.editor.getBlocks().length === 1500,
  );
  await page.waitForTimeout(150);

  const bench = await page.evaluate(async () => {
    const wb = (window as unknown as BenchmarkWindow).__cadratWorkbench!;
    const blocks = wb.editor.getBlocks();
    const totalChars = blocks.reduce((sum, b) => sum + b.text.length, 0);
    const mountedDomBlocks = document.querySelectorAll('.cadrat-block-row').length;

    // 20 rapid search-query highlight updates -> 0 DOM mutations inside .cadrat-surface
    const surface = document.querySelector('.cadrat-surface')!;
    let mutations = 0;
    const obs = new MutationObserver((recs) => {
      mutations += recs.length;
    });
    obs.observe(surface, { childList: true, subtree: true, characterData: true });
    const terms = ['苏晚照', '青玉佩', '铁匣', '林渊', '城南', '暗巷', '北境', '夜色', '偏殿', '残烛'];
    for (let i = 0; i < 20; i++) {
      wb.editor.setSearchQuery(terms[i % terms.length]!);
      await new Promise((r) => requestAnimationFrame(r));
    }
    mutations += obs.takeRecords().length;
    obs.disconnect();

    // 25 sequential edits measuring edit -> requestAnimationFrame paint duration
    const targetBlockId = blocks[1]!.id;
    const frameTimes: number[] = [];
    for (let i = 0; i < 25; i++) {
      const t0 = performance.now();
      wb.editor.insertText(targetBlockId, 0, 0, '风');
      await new Promise((r) => requestAnimationFrame(r));
      frameTimes.push(performance.now() - t0);
    }

    return {
      totalBlocks: blocks.length,
      totalChars,
      mountedDomBlocks,
      highlightMutations: mutations,
      frameTimes,
    };
  });

  const p50Ms = percentile(bench.frameTimes, 50);
  const p95Ms = percentile(bench.frameTimes, 95);
  const p99Ms = percentile(bench.frameTimes, 99);

  console.log(
    '[SLA-METRICS]',
    JSON.stringify({
      engine: browserName,
      shadowLatencyMs,
      totalBlocks: bench.totalBlocks,
      totalChars: bench.totalChars,
      mountedDomBlocks: bench.mountedDomBlocks,
      highlightMutations: bench.highlightMutations,
      inputToPaintP50Ms: p50Ms,
      inputToPaintP95Ms: p95Ms,
      inputToPaintP99Ms: p99Ms,
    }),
  );

  expect(shadowLatencyMs).toBeLessThanOrEqual(300);
  expect(bench.totalBlocks).toBe(1500);
  expect(bench.totalChars).toBeGreaterThanOrEqual(50_000);
  expect(bench.mountedDomBlocks).toBeGreaterThan(0);
  expect(bench.mountedDomBlocks).toBeLessThanOrEqual(80);
  expect(bench.highlightMutations).toBe(0);
  expect(p95Ms).toBeLessThanOrEqual(50);

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
