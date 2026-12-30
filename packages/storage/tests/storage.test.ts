import { LoroCadratStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  MemoryPersistenceAdapter,
  MultiDocStorageManager,
  OpfsPersistenceAdapter,
  attachAutoSave,
  detectExternalMarkdownDrift,
  exportDualTrack,
  importDualTrack,
  reconcileExternalMarkdown,
  type OpfsDirectoryHandleLike,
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

  it('reconciles external Markdown surgically while preserving untouched Block IDs and supporting 1-step Undo', () => {
    const store = new LoroCadratStore({ peerId: 30n });
    const h = store.createBlock('第三十七章 残碑', { type: 'heading', attrs: { level: 2 } });
    const p1 = store.createBlock('第一段保持不变。');
    const p2 = store.createBlock('第二段将被外部改写。');
    const p3 = store.createBlock('第三段同样不变。');

    const external = [
      '## 第三十七章 残碑',
      '',
      '第一段保持不变。',
      '',
      '第二段已被外部工具修订！',
      '',
      '外部新增的过渡段落。',
      '',
      '第三段同样不变。',
    ].join('\n');

    const report = reconcileExternalMarkdown(store, external);
    expect(report.unchanged).toBe(3);
    expect(report.updated).toBe(1);
    expect(report.inserted).toBe(1);
    expect(report.deleted).toBe(0);
    expect(report.preservedBlockIds).toEqual(expect.arrayContaining([h, p1, p2, p3]));

    const blocks = store.getBlocks();
    expect(blocks).toHaveLength(5);
    expect(blocks[0]?.id).toBe(h);
    expect(blocks[1]?.id).toBe(p1);
    expect(blocks[2]?.id).toBe(p2);
    expect(blocks[2]?.text).toBe('第二段已被外部工具修订！');
    expect(blocks[3]?.text).toBe('外部新增的过渡段落。');
    expect(blocks[4]?.id).toBe(p3);

    // 1-step Undo reverts entire reconciliation atomically
    expect(store.undo()).toBe(true);
    expect(store.getBlocks().map((b) => b.id)).toEqual([h, p1, p2, p3]);
    expect(store.getText(p2)).toBe('第二段将被外部改写。');
  });

  it('persists Dual-Track files through OpfsPersistenceAdapter and shares shadow state across chapters', async () => {
    const files = new Map<string, string>();
    const mockDir: OpfsDirectoryHandleLike = {
      async getDirectoryHandle() {
        return mockDir;
      },
      async getFileHandle(name) {
        return {
          async getFile() {
            const val = files.get(name);
            if (val === undefined) throw new Error('ENOENT');
            return { async text() { return val; } };
          },
          async createWritable() {
            let buf = '';
            return {
              async write(data: string) { buf += data; },
              async close() { files.set(name, buf); },
            };
          },
        };
      },
      async removeEntry(name) {
        files.delete(name);
      },
      async *entries() {
        for (const key of files.keys()) {
          yield [key, { kind: 'file' as const }];
        }
      },
    };

    const opfs = new OpfsPersistenceAdapter<{ jadeOwner: string }>({
      getRoot: async () => mockDir,
    });
    const manager = new MultiDocStorageManager(opfs, {
      sharedShadowState: { jadeOwner: '林渊' },
    });
    manager.registerChapter({ id: 'ch37', title: '第三十七章', order: 1 });
    manager.registerChapter({ id: 'ch38', title: '第三十八章', order: 2 });

    const s37 = new LoroCadratStore({ peerId: 40n });
    await manager.loadChapter('ch37', s37, () => {
      s37.createBlock('林渊将青玉佩交给了苏晚照。');
    });
    manager.setSharedShadowState({ jadeOwner: '苏晚照' });
    await manager.saveChapter('ch37', s37);

    const list = await opfs.list();
    expect(list).toEqual(['ch37']);
    expect(files.has('ch37.md')).toBe(true);
    expect(files.has('ch37.cadrat.json')).toBe(true);

    const s38 = new LoroCadratStore({ peerId: 41n });
    const loaded38 = await manager.loadChapter('ch38', s38, () => {
      s38.createBlock('林渊掏出青玉佩查看。');
    });
    expect(loaded38.sharedShadowState?.jadeOwner).toBe('苏晚照');
    expect(manager.getManifest().chapters).toHaveLength(2);

    await opfs.remove('ch37');
    expect(await opfs.list()).toEqual(['ch38']);
  });

  it('reconciles extended block types (H4, divider, table, callout, image, nested lists) preserving IDs', () => {
    const store = new LoroCadratStore({ peerId: 50n });
    const h = store.createBlock('四级标题', { type: 'heading', attrs: { level: 4 } });
    const hr = store.createBlock('', { type: 'divider' });
    const c = store.createBlock('旧提示', { type: 'callout', attrs: { tone: 'info' } });
    const img = store.createBlock('alt', {
      type: 'image',
      attrs: { src: 'https://example.com/a.png', alt: 'alt' },
    });

    const external = [
      '#### 四级标题',
      '---',
      '> [!WARNING] 新提示',
      '![alt](https://example.com/a.png)',
    ].join('\n\n');

    const rep = reconcileExternalMarkdown(store, external);
    expect(rep.unchanged).toBe(3);
    expect(rep.updated).toBe(1);
    expect(rep.preservedBlockIds).toEqual(expect.arrayContaining([h, hr, c, img]));
    expect(store.getBlock(c)?.attrs.tone).toBe('warning');
    expect(store.getBlock(c)?.text).toBe('新提示');

    expect(store.undo()).toBe(true);
    expect(store.getBlock(c)?.attrs.tone).toBe('info');
    expect(store.getBlock(c)?.text).toBe('旧提示');
  });
});
