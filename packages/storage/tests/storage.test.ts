import { LoroCadratStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  MemoryPersistenceAdapter,
  attachAutoSave,
  detectExternalMarkdownDrift,
  exportDualTrack,
  importDualTrack,
} from '../src/index';

describe('@cadrat/storage', () => {
  it('round-trips Dual-Track (.md + .cadrat sidecar) losslessly with shadow state', () => {
    const source = new LoroCadratStore({ peerId: 1n });
    const h = source.createBlock('第三十七章 残碑', { type: 'heading', attrs: { level: 2 } });
    const p = source.createBlock('林渊握紧青玉佩。');
    source.setMark(p, 0, 2, 'bold', true);

    const bundle = exportDualTrack(source, {
      docId: 'ch-37',
      shadowState: { linyuanStatus: 'injured', owner: '林渊' },
    });

    expect(bundle.markdown).not.toContain('[b:');
    expect(bundle.markdown).toContain('## 第三十七章 残碑');
    expect(bundle.sidecar.blockAnchors[h]).toBeTruthy();
    expect(bundle.sidecar.shadowState).toEqual({ linyuanStatus: 'injured', owner: '林渊' });

    const target = new LoroCadratStore({ peerId: 2n });
    const loaded = importDualTrack(target, bundle);
    expect(loaded.source).toBe('sidecar');
    expect(loaded.shadowState).toEqual({ linyuanStatus: 'injured', owner: '林渊' });
    expect(target.getBlock(p)?.runs[0]?.marks?.bold).toBe(true);
    expect(target.getBlock(h)?.id).toBe(h);
  });

  it('cold-imports plain external Markdown and detects drift', () => {
    const store = new LoroCadratStore({ peerId: 3n });
    const res = importDualTrack(store, {
      markdown: '# 外来标题\n\n正文包含 **加粗**。',
    });
    expect(res.source).toBe('markdown');
    expect(store.getBlocks()).toHaveLength(2);
    expect(store.getBlocks()[0]?.type).toBe('heading');
    expect(store.getBlocks()[1]?.runs.find((r) => r.text === '加粗')?.marks?.bold).toBe(true);

    expect(detectExternalMarkdownDrift(store, '# 外来标题\n\n正文包含 **加粗**。').drifted).toBe(false);
    const drift = detectExternalMarkdownDrift(store, '# 外来标题\n\n正文被外部改写。');
    expect(drift.drifted).toBe(true);
    expect(drift.changedLines).toBeGreaterThan(0);
  });

  it('persists 50 offline edits, reloads cleanly, and merges with concurrent peer', async () => {
    const adapter = new MemoryPersistenceAdapter<{ revision: number }>();
    const peerA = new LoroCadratStore({ peerId: 10n });
    const peerB = new LoroCadratStore({ peerId: 20n });
    const b0 = peerA.createBlock('离线起点');
    peerB.importUpdate(peerA.exportSnapshot());

    const auto = attachAutoSave(peerA, adapter, {
      docId: 'novel-1',
      getShadowState: () => ({ revision: 50 }),
      debounceMs: 5000,
    });

    for (let i = 1; i <= 50; i++) {
      peerA.insertText(b0, peerA.getText(b0).length, `-${i}`);
    }
    await auto.flushNow();
    auto.dispose();

    // Concurrent edit on peerB while peerA was offline
    peerB.insertText(b0, 0, '【远端】');

    // Reload peerA from persistence into brand-new store instance
    const reloaded = new LoroCadratStore({ peerId: 11n });
    const saved = await adapter.load('novel-1');
    expect(saved).not.toBeNull();
    importDualTrack(reloaded, saved!);
    expect(reloaded.getText(b0)).toContain('-50');
    expect(saved!.sidecar.shadowState?.revision).toBe(50);

    // Merge with peerB — zero edits lost on either side
    reloaded.importUpdate(peerB.exportSnapshot());
    peerB.importUpdate(reloaded.exportSnapshot());
    expect(reloaded.getText(b0)).toBe(peerB.getText(b0));
    expect(reloaded.getText(b0)).toContain('【远端】');
    expect(reloaded.getText(b0)).toContain('-50');
  });
});
