import {
  HighlightRegistryManager,
  buildStaticRangesForBlock,
  collectTextNodes,
  supportsCustomHighlights,
  type TextNodeEntry,
} from '../core/highlight-registry';
import { generateStressBlocks } from '../core/sample-fiction';

interface IndexedRange {
  blockIdx: number;
  start: number;
  end: number;
}

export interface Probe3StressMetrics {
  customHighlightSupported: boolean;
  totalBlocks: number;
  visibleBlocksCount: number;
  deferredBlocksCount: number;
  totalConfiguredRanges: number;
  totalStaticRangesPerFrame: number;
  domMutationsDuringStress: number;
  framesRun: number;
  avgFrameMs: number;
  p95FrameMs: number;
  p99FrameMs: number;
  effectiveFps: number;
  avgViewportRebuildMs: number;
}

export interface Probe3Api {
  runStress: (frames?: number) => Promise<Probe3StressMetrics>;
  getLastMetrics: () => Probe3StressMetrics | null;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Math.round(sorted[idx]! * 100) / 100;
}

export function mountProbe3(container: HTMLElement): Probe3Api {
  const TOTAL_BLOCKS = 1000;
  const blocksText = generateStressBlocks(TOTAL_BLOCKS);
  const registry = new HighlightRegistryManager();

  container.innerHTML = `
    <div class="probe-card">
      <h2>Probe 3：CSS Custom Highlight API 零侵入压测（1,000 块 / ~4.5 万字）</h2>
      <p class="lead">
        首屏外块（<code>index &gt;= 20</code>）启用 <code>content-visibility: auto</code> 与 <code>contain-intrinsic-size</code>；
        叠加 5 个优先级高亮层（搜索、警告、防吃书错误、远程选区、AI 删除线），以 60Hz 动态更新 20 处区间并监控 <code>MutationObserver</code>。
      </p>
      <div class="toolbar">
        <button class="btn primary" id="p3-run">运行 180 帧零侵入压测</button>
        <button class="btn" id="p3-scroll-mid">滚到第 500 块</button>
        <button class="btn" id="p3-scroll-top">回到顶部</button>
      </div>
      <div class="metrics-grid">
        <div class="metric-box"><div class="metric-label">DOM Mutations</div><div class="metric-value ok" id="p3-m-mut">-</div></div>
        <div class="metric-box"><div class="metric-label">Effective FPS</div><div class="metric-value" id="p3-m-fps">-</div></div>
        <div class="metric-box"><div class="metric-label">P95 / P99 Frame (ms)</div><div class="metric-value" id="p3-m-p95">-</div></div>
        <div class="metric-box"><div class="metric-label">Visible / Total Blocks</div><div class="metric-value" id="p3-m-vis">-</div></div>
        <div class="metric-box"><div class="metric-label">StaticRanges / Frame</div><div class="metric-value" id="p3-m-ranges">-</div></div>
        <div class="metric-box"><div class="metric-label">Rebuild Avg (ms)</div><div class="metric-value" id="p3-m-rebuild">-</div></div>
      </div>
      <div id="p3-scroll" class="stress-scroll" style="margin-top:12px;"></div>
    </div>
  `;

  const scrollEl = container.querySelector<HTMLElement>('#p3-scroll')!;
  const mMut = container.querySelector<HTMLElement>('#p3-m-mut')!;
  const mFps = container.querySelector<HTMLElement>('#p3-m-fps')!;
  const mP95 = container.querySelector<HTMLElement>('#p3-m-p95')!;
  const mVis = container.querySelector<HTMLElement>('#p3-m-vis')!;
  const mRanges = container.querySelector<HTMLElement>('#p3-m-ranges')!;
  const mRebuild = container.querySelector<HTMLElement>('#p3-m-rebuild')!;

  const blockEls: HTMLElement[] = [];
  const textNodeCache = new Map<number, TextNodeEntry[]>();
  const visibleBlocks = new Set<number>();
  let deferredBlocksCount = 0;

  const frag = document.createDocumentFragment();
  for (let i = 0; i < TOTAL_BLOCKS; i++) {
    const div = document.createElement('div');
    div.className = 'stress-block';
    // Apply content-visibility: auto ONLY strictly below the fold (index >= 20)
    if (i >= 20) {
      div.classList.add('deferred');
      deferredBlocksCount++;
    }
    div.dataset.idx = String(i);
    div.textContent = blocksText[i]!;
    blockEls.push(div);
    frag.append(div);
  }
  scrollEl.append(frag);

  // Seed initial viewport before async IntersectionObserver callback fires.
  for (let i = 0; i < Math.min(35, TOTAL_BLOCKS); i++) {
    visibleBlocks.add(i);
  }

  const getEntries = (idx: number): TextNodeEntry[] => {
    let cached = textNodeCache.get(idx);
    if (!cached) {
      cached = collectTextNodes(blockEls[idx]!);
      textNodeCache.set(idx, cached);
    }
    return cached;
  };

  // Precompute static highlight datasets across all 1,000 blocks (>500 ranges total).
  const searchRanges: IndexedRange[] = [];
  const warnRanges: IndexedRange[] = [];
  const errorRanges: IndexedRange[] = [];
  for (let i = 0; i < TOTAL_BLOCKS; i++) {
    const text = blocksText[i]!;
    const hitIdx = text.indexOf('林渊');
    if (hitIdx !== -1) searchRanges.push({ blockIdx: i, start: hitIdx, end: hitIdx + 2 });
    const jadeIdx = text.indexOf('青玉佩');
    if (jadeIdx !== -1) searchRanges.push({ blockIdx: i, start: jadeIdx, end: jadeIdx + 3 });
    if (i % 8 === 0) warnRanges.push({ blockIdx: i, start: 8, end: Math.min(text.length, 20) });
    if (i % 16 === 0) errorRanges.push({ blockIdx: i, start: 18, end: Math.min(text.length, 30) });
  }

  const buildViewportHighlight = (ranges: IndexedRange[]): StaticRange[] => {
    const out: StaticRange[] = [];
    for (const r of ranges) {
      if (!visibleBlocks.has(r.blockIdx)) continue;
      out.push(...buildStaticRangesForBlock(getEntries(r.blockIdx), r.start, r.end));
    }
    return out;
  };

  const applyFrame = (tick: number): { staticRangeCount: number; rebuildMs: number } => {
    const t0 = performance.now();
    const visibleArr = Array.from(visibleBlocks).sort((a, b) => a - b);

    const dynamicRemote: StaticRange[] = [];
    const dynamicAiDel: StaticRange[] = [];

    if (visibleArr.length > 0) {
      for (let i = 0; i < 10; i++) {
        const blkIdx = visibleArr[i % visibleArr.length]!;
        const len = blocksText[blkIdx]!.length;
        const start = 7 + ((tick + i * 3) % Math.max(1, len - 18));
        dynamicRemote.push(...buildStaticRangesForBlock(getEntries(blkIdx), start, start + 6));
      }
      for (let i = 0; i < 20; i++) {
        const blkIdx = visibleArr[i % visibleArr.length]!;
        const len = blocksText[blkIdx]!.length;
        const start = 10 + ((tick * 2 + i * 5) % Math.max(1, len - 22));
        dynamicAiDel.push(...buildStaticRangesForBlock(getEntries(blkIdx), start, start + 8));
      }
    }

    const sr = buildViewportHighlight(searchRanges);
    const wr = buildViewportHighlight(warnRanges);
    const er = buildViewportHighlight(errorRanges);

    registry.setLayerRanges('cadrat-search', sr);
    registry.setLayerRanges('cadrat-lint-warn', wr);
    registry.setLayerRanges('cadrat-lint-error', er);
    registry.setLayerRanges('cadrat-remote-sel', dynamicRemote);
    registry.setLayerRanges('cadrat-ai-diff-del', dynamicAiDel);

    const rebuildMs = performance.now() - t0;
    return {
      staticRangeCount: sr.length + wr.length + er.length + dynamicRemote.length + dynamicAiDel.length,
      rebuildMs,
    };
  };

  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const idx = Number((entry.target as HTMLElement).dataset.idx);
        if (entry.isIntersecting) {
          visibleBlocks.add(idx);
        } else {
          visibleBlocks.delete(idx);
        }
      }
      mVis.textContent = `${visibleBlocks.size} / ${TOTAL_BLOCKS}`;
      applyFrame(0);
    },
    { root: scrollEl, rootMargin: '250px 0px' },
  );
  for (const el of blockEls) {
    io.observe(el);
  }

  let stressMutationCount = 0;
  let measuring = false;
  const observer = new MutationObserver((records) => {
    if (measuring) {
      stressMutationCount += records.length;
    }
  });
  observer.observe(scrollEl, { childList: true, subtree: true, characterData: true, attributes: true });

  let lastMetrics: Probe3StressMetrics | null = null;

  const runStress = async (frames = 120): Promise<Probe3StressMetrics> => {
    stressMutationCount = 0;
    measuring = true;
    const frameDeltas: number[] = [];
    const rebuildTimes: number[] = [];
    let totalRangesLast = 0;

    await new Promise<void>((resolve) => {
      let tick = 0;
      let prev = performance.now();
      const step = (now: number) => {
        if (tick > 0) {
          frameDeltas.push(now - prev);
        }
        prev = now;
        const { staticRangeCount, rebuildMs } = applyFrame(tick);
        totalRangesLast = staticRangeCount;
        rebuildTimes.push(rebuildMs);
        tick++;
        if (tick <= frames) {
          requestAnimationFrame(step);
        } else {
          resolve();
        }
      };
      requestAnimationFrame(step);
    });

    // Flush any queued mutations from the last frame before stopping measurement.
    const pending = observer.takeRecords();
    if (pending.length > 0) {
      stressMutationCount += pending.length;
    }
    measuring = false;
    const sorted = [...frameDeltas].sort((a, b) => a - b);
    const avgFrameMs =
      frameDeltas.length === 0 ? 0 : frameDeltas.reduce((a, b) => a + b, 0) / frameDeltas.length;
    const avgRebuildMs =
      rebuildTimes.length === 0 ? 0 : rebuildTimes.reduce((a, b) => a + b, 0) / rebuildTimes.length;
    const effectiveFps = avgFrameMs > 0 ? Math.round((1000 / avgFrameMs) * 10) / 10 : 0;

    const metrics: Probe3StressMetrics = {
      customHighlightSupported: supportsCustomHighlights(),
      totalBlocks: TOTAL_BLOCKS,
      visibleBlocksCount: visibleBlocks.size,
      deferredBlocksCount,
      totalConfiguredRanges: searchRanges.length + warnRanges.length + errorRanges.length + 30,
      totalStaticRangesPerFrame: totalRangesLast,
      domMutationsDuringStress: stressMutationCount,
      framesRun: frames,
      avgFrameMs: Math.round(avgFrameMs * 100) / 100,
      p95FrameMs: percentile(sorted, 95),
      p99FrameMs: percentile(sorted, 99),
      effectiveFps,
      avgViewportRebuildMs: Math.round(avgRebuildMs * 100) / 100,
    };

    lastMetrics = metrics;
    mMut.textContent = String(metrics.domMutationsDuringStress);
    mMut.className = `metric-value ${metrics.domMutationsDuringStress === 0 ? 'ok' : 'err'}`;
    mFps.textContent = `${metrics.effectiveFps} fps`;
    mP95.textContent = `${metrics.p95FrameMs} / ${metrics.p99FrameMs}`;
    mVis.textContent = `${metrics.visibleBlocksCount} / ${metrics.totalBlocks}`;
    mRanges.textContent = String(metrics.totalStaticRangesPerFrame);
    mRebuild.textContent = String(metrics.avgViewportRebuildMs);
    return metrics;
  };

  container.querySelector('#p3-run')!.addEventListener('click', () => {
    void runStress(180);
  });
  container.querySelector('#p3-scroll-mid')!.addEventListener('click', () => {
    blockEls[500]?.scrollIntoView({ block: 'center' });
  });
  container.querySelector('#p3-scroll-top')!.addEventListener('click', () => {
    scrollEl.scrollTop = 0;
  });

  // Initial paint
  applyFrame(0);
  mVis.textContent = `${visibleBlocks.size} / ${TOTAL_BLOCKS}`;

  return {
    runStress,
    getLastMetrics: () => lastMetrics,
  };
}
