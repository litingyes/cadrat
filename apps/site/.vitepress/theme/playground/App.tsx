import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CadratProposalStore,
  createLocalDemoProvider,
  createOpenAICompatibleProvider,
  streamProposalFromProvider,
  type CadratAiProvider,
} from '@cadrat/ai';
import {
  CadratEditor,
  calloutPlugin,
  sceneBeatPlugin,
  type BlockNode,
  type CheckpointRecord,
  type Diagnostic,
} from '@cadrat/core';
import { LoroCadratStore, LoroPresenceStore } from '@cadrat/crdt-loro';
import type {
  CadratDomView,
  CustomBlockRenderer,
  RemoteCursorRange,
  SelectionRectContext,
  SlashTriggerContext,
} from '@cadrat/dom';
import { CadratEditorView, useCadratEditor } from '@cadrat/react';
import {
  ShadowStateBus,
  createDefaultFictionBible,
  createFictionContinuityProjector,
  type FictionBible,
  type StateDiffProposal,
  type WorkerTransport,
} from '@cadrat/state';
import {
  IndexedDbPersistenceAdapter,
  attachAutoSave,
  detectExternalMarkdownDrift,
  exportDualTrack,
  importDualTrack,
  reconcileExternalMarkdown,
  type AutoSaveController,
  type ReconcileReport,
} from '@cadrat/storage';
import { BroadcastChannelSyncTransport, CadratSyncSession } from '@cadrat/sync';
import { generateLongNovelBlocks, seedChapter38, seedDefaultChapter } from './sample-chapter';

const DOC_ID = 'cadrat-workbench-ch37';
const CHAPTER_KEYS: Record<'ch37' | 'ch38', string> = {
  ch37: DOC_ID,
  ch38: 'cadrat-workbench-ch38',
};

function getRoomId(): string {
  const param = new URLSearchParams(window.location.search).get('room');
  return param && param.trim().length > 0 ? param.trim() : 'cadrat-workbench-room';
}

interface HoverTooltip {
  x: number;
  y: number;
  title: string;
  body: string;
}

function createWorkerTransport(): WorkerTransport {
  const worker = new Worker(new URL('./shadow.worker.ts', import.meta.url), {
    type: 'module',
  });
  return {
    postMessage(msg) {
      worker.postMessage(msg);
    },
    onMessage(handler) {
      const listener = (ev: MessageEvent) => handler(ev.data);
      worker.addEventListener('message', listener);
      return () => worker.removeEventListener('message', listener);
    },
    terminate() {
      worker.terminate();
    },
  };
}

export function App() {
  const [ready, setReady] = useState(false);
  const [saveStatus, setSaveStatus] = useState('加载中...');
  const [search, setSearch] = useState('青玉佩');
  const [virtualMode, setVirtualMode] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [bible, setBible] = useState<FictionBible>(() => createDefaultFictionBible());
  const [pendingDiffs, setPendingDiffs] = useState<StateDiffProposal[]>([]);
  const [tooltip, setTooltip] = useState<HoverTooltip | null>(null);
  const [exportData, setExportData] = useState<{ md: string; sidecar: string } | null>(null);
  const [syncStatus, setSyncStatus] = useState('offline');
  const [remotePresences, setRemotePresences] = useState<RemoteCursorRange[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointRecord[]>([]);
  const [slashCtx, setSlashCtx] = useState<SlashTriggerContext | null>(null);
  const [selCtx, setSelCtx] = useState<SelectionRectContext | null>(null);
  const [aiStreaming, setAiStreaming] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [showByok, setShowByok] = useState(false);
  const [byok, setByok] = useState({ enabled: false, baseUrl: '', model: '', apiKey: '' });
  const [activeChapter, setActiveChapter] = useState<'ch37' | 'ch38'>('ch37');
  const [reconcileMd, setReconcileMd] = useState('');
  const [reconcileReport, setReconcileReport] = useState<ReconcileReport | null>(null);
  const activeChapterRef = useRef<'ch37' | 'ch38'>('ch37');
  activeChapterRef.current = activeChapter;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const proposalHostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<CadratDomView | null>(null);
  const autoSaveRef = useRef<AutoSaveController | null>(null);
  const adapterRef = useRef<IndexedDbPersistenceAdapter<FictionBible> | null>(null);
  const syncRef = useRef<CadratSyncSession | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const byokRef = useRef(byok);
  byokRef.current = byok;
  const checkpointsRef = useRef<CheckpointRecord[]>([]);
  checkpointsRef.current = checkpoints;
  const bibleRef = useRef<FictionBible>(bible);
  bibleRef.current = bible;

  const getActiveProvider = (delayOverride?: number): CadratAiProvider => {
    const cfg = byokRef.current;
    if (cfg.enabled && cfg.baseUrl.trim() && cfg.apiKey.trim() && cfg.model.trim()) {
      return createOpenAICompatibleProvider({
        baseUrl: cfg.baseUrl.trim(),
        apiKey: cfg.apiKey.trim(),
        model: cfg.model.trim(),
      });
    }
    return createLocalDemoProvider({ chunkDelayMs: delayOverride ?? 10 });
  };

  const runAiStream = async (
    kind: 'continue' | 'rewrite' | 'tighten' | 'expand_beat',
    blockId: string,
    startOffset: number,
    endOffset: number,
    delayMs?: number,
  ) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setAiError(null);
    setAiStreaming(true);
    try {
      const provider = getActiveProvider(delayMs);
      if (kind === 'continue') {
        await streamProposalFromProvider(runtime.store, runtime.proposals, provider, {
          kind: 'inline_ghost',
          targetBlockId: blockId,
          offset: endOffset,
          intent: 'continue',
          reason: 'AI 续写幽灵提案',
          signal: ac.signal,
        });
      } else if (kind === 'expand_beat') {
        await streamProposalFromProvider(runtime.store, runtime.proposals, provider, {
          kind: 'block_patch',
          targetBlockId: blockId,
          op: 'replace',
          intent: 'expand_beat',
          reason: '节拍展开为正文',
          signal: ac.signal,
        });
      } else {
        await streamProposalFromProvider(runtime.store, runtime.proposals, provider, {
          kind: 'inline_patch',
          targetBlockId: blockId,
          startOffset,
          endOffset,
          intent: kind,
          reason: kind === 'rewrite' ? 'AI 润色' : 'AI 精简',
          signal: ac.signal,
        });
      }
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      if (abortRef.current === ac) {
        abortRef.current = null;
        setAiStreaming(false);
      }
    }
  };

  type SlashCommandId =
    | 'continue'
    | 'heading1'
    | 'heading2'
    | 'heading3'
    | 'heading4'
    | 'bullet'
    | 'ordered'
    | 'task'
    | 'quote'
    | 'code'
    | 'divider'
    | 'table'
    | 'image'
    | 'details'
    | 'callout'
    | 'math'
    | 'embed'
    | 'scene-beat';

  const SLASH_ITEMS: { id: SlashCommandId; label: string; keywords: string }[] = [
    { id: 'continue', label: 'AI 续写幽灵提案', keywords: 'ai continue ghost' },
    { id: 'heading1', label: '一级标题 (H1)', keywords: 'h1 heading title' },
    { id: 'heading2', label: '二级标题 (H2)', keywords: 'h2 heading subtitle' },
    { id: 'heading3', label: '三级标题 (H3)', keywords: 'h3 heading' },
    { id: 'heading4', label: '四级标题 (H4)', keywords: 'h4 heading' },
    { id: 'bullet', label: '无序列表', keywords: 'bullet ul list' },
    { id: 'ordered', label: '有序列表', keywords: 'ordered ol list number' },
    { id: 'task', label: '待办事项', keywords: 'task todo checkbox' },
    { id: 'quote', label: '引用块', keywords: 'quote blockquote' },
    { id: 'code', label: '代码块', keywords: 'code fence pre' },
    { id: 'divider', label: '分割线', keywords: 'divider hr line' },
    { id: 'table', label: '表格 (3×3)', keywords: 'table grid' },
    { id: 'image', label: '图片', keywords: 'image img figure' },
    { id: 'details', label: '折叠面板', keywords: 'details toggle accordion' },
    { id: 'callout', label: '提示块', keywords: 'callout alert note' },
    { id: 'math', label: '数学公式 (TeX)', keywords: 'math latex tex formula' },
    { id: 'embed', label: '嵌入卡片 / 媒体', keywords: 'embed video audio bookmark' },
    { id: 'scene-beat', label: '大纲节拍', keywords: 'scene beat outline' },
  ];

  const runSlashCommand = (cmd: SlashCommandId, targetBlockId?: string) => {
    const blocks = runtime.editor.getBlocks();
    const bid = targetBlockId ?? slashCtx?.blockId ?? blocks[blocks.length - 1]?.id;
    setSlashCtx(null);
    if (!bid) return;
    const target = runtime.store.getBlock(bid);
    if (!target) return;

    if (cmd === 'continue') {
      void runAiStream('continue', bid, target.length, target.length);
      return;
    }
    const insertIdx = target.index + 1;
    switch (cmd) {
      case 'heading1':
        runtime.store.createBlock('新一级标题', { type: 'heading', attrs: { level: 1 }, parentId: target.parentId, index: insertIdx });
        break;
      case 'heading2':
        runtime.store.createBlock('新小节标题', { type: 'heading', attrs: { level: 2 }, parentId: target.parentId, index: insertIdx });
        break;
      case 'heading3':
        runtime.store.createBlock('新三级标题', { type: 'heading', attrs: { level: 3 }, parentId: target.parentId, index: insertIdx });
        break;
      case 'heading4':
        runtime.store.createBlock('新四级标题', { type: 'heading', attrs: { level: 4 }, parentId: target.parentId, index: insertIdx });
        break;
      case 'bullet':
        runtime.store.createBlock('列表项', { type: 'bullet', parentId: target.parentId, index: insertIdx });
        break;
      case 'ordered':
        runtime.store.createBlock('步骤一', { type: 'ordered', parentId: target.parentId, index: insertIdx });
        break;
      case 'task':
        runtime.store.createBlock('待办事项', { type: 'task', attrs: { checked: false }, parentId: target.parentId, index: insertIdx });
        break;
      case 'quote':
        runtime.store.createBlock('引用内容', { type: 'quote', parentId: target.parentId, index: insertIdx });
        break;
      case 'code':
        runtime.store.createBlock('// code', { type: 'code', attrs: { language: 'ts' }, parentId: target.parentId, index: insertIdx });
        break;
      case 'divider':
        runtime.editor.insertDivider(bid);
        break;
      case 'table':
        runtime.editor.insertTable(bid, { rows: 3, cols: 3, headerRow: true });
        break;
      case 'image':
        runtime.editor.insertImage(bid, { src: 'https://placehold.co/640x240/png', alt: '示例图片', caption: '图片说明' });
        break;
      case 'details':
        runtime.editor.insertDetails(bid, '折叠标题', { open: true, initialChildText: '折叠内容…' });
        break;
      case 'callout':
        runtime.store.createBlock('新提示块内容', { type: 'callout', attrs: { tone: 'info' }, parentId: target.parentId, index: insertIdx });
        break;
      case 'math':
        runtime.editor.insertMath(bid, 'E = mc^2');
        break;
      case 'embed':
        runtime.editor.insertEmbed(bid, { kind: 'bookmark', src: 'https://cadrat.dev', title: 'Cadrat Docs' });
        break;
      case 'scene-beat':
        runtime.store.createBlock('新场景节拍', { type: 'scene-beat', attrs: { expanded: false }, parentId: target.parentId, index: insertIdx });
        break;
    }
  };

  const runtime = useMemo(() => {
    const peerNum = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
    const peerId = `tab-${peerNum.toString(36)}`;
    const store = new LoroCadratStore({ peerId: peerNum });
    const editor = new CadratEditor(store, { plugins: [calloutPlugin, sceneBeatPlugin] });
    const proposals = new CadratProposalStore(store);
    return { store, peerId, editor, proposals };
  }, []);

  const busRef = useRef<ShadowStateBus<FictionBible> | null>(null);
  const snap = useCadratEditor(runtime.editor);

  useEffect(() => {
    let cancelled = false;
    const adapter = new IndexedDbPersistenceAdapter<FictionBible>();
    adapterRef.current = adapter;
    const presence = new LoroPresenceStore(runtime.peerId);
    let unsubPresence: (() => void) | undefined;
    let unsubSyncStatus: (() => void) | undefined;

    const init = async () => {
      let initialBible = createDefaultFictionBible();
      try {
        const saved = await adapter.load(DOC_ID);
        if (cancelled) return;
        for (const b of runtime.store.getBlocks()) {
          runtime.store.deleteBlock(b.id, false, 'init-reset');
        }
        if (saved) {
          const loaded = importDualTrack(runtime.store, saved);
          if (loaded.shadowState) {
            initialBible = loaded.shadowState;
          }
          setSaveStatus('已从 IndexedDB 恢复');
        } else {
          seedDefaultChapter(runtime.store);
          setSaveStatus('已载入示例章节');
        }
      } catch {
        if (cancelled) return;
        for (const b of runtime.store.getBlocks()) {
          runtime.store.deleteBlock(b.id, false, 'init-reset');
        }
        seedDefaultChapter(runtime.store);
        setSaveStatus('本地内存模式');
      }

      if (cancelled) return;

      const bus = new ShadowStateBus(
        createFictionContinuityProjector(initialBible),
        createWorkerTransport(),
        initialBible,
      );
      busRef.current = bus;
      setBible(initialBible);

      bus.subscribe((s) => {
        setBible(s.state);
        setPendingDiffs(s.pendingDiffs);
      });
      bus.bindToEditor(runtime.editor);
      runtime.editor.setSearchQuery(search);

      const auto = attachAutoSave(runtime.store, adapter, {
        docId: DOC_ID,
        getShadowState: () => bus.getSnapshot().state,
        debounceMs: 300,
        onSaved: (ts) => setSaveStatus(`已自动保存 ${ts.slice(11, 19)}`),
        onError: () => setSaveStatus('保存失败'),
      });
      autoSaveRef.current = auto;

      unsubPresence = presence.subscribe(() => {
        setRemotePresences(presence.getRemotePresences());
      });
      const syncSession = new CadratSyncSession({
        store: runtime.store,
        presence,
        transport: new BroadcastChannelSyncTransport(getRoomId()),
        roomId: getRoomId(),
        peerId: runtime.peerId,
      });
      syncRef.current = syncSession;
      unsubSyncStatus = syncSession.onStatusChange((st) => setSyncStatus(st));
      syncSession.start();

      const createCheckpoint = (label?: string): CheckpointRecord => {
        const nextIdx = checkpointsRef.current.length + 1;
        const cp: CheckpointRecord = {
          id: `cp-${Date.now()}-${nextIdx}`,
          label: label ?? `v${nextIdx}`,
          createdAt: new Date().toISOString(),
          frontier: runtime.store.getFrontier(),
        };
        setCheckpoints((prev) => [cp, ...prev]);
        return cp;
      };

      const restoreCheckpoint = (id: string): boolean => {
        const target = checkpointsRef.current.find((c) => c.id === id);
        if (!target || !runtime.store.restoreFrontier) return false;
        runtime.store.restoreFrontier(target.frontier, 'restore-checkpoint');
        return true;
      };

      setReady(true);

      const switchChapter = async (nextId: 'ch37' | 'ch38') => {
        if (nextId === activeChapterRef.current) return;
        const curKey = CHAPTER_KEYS[activeChapterRef.current];
        const nextKey = CHAPTER_KEYS[nextId];
        const sharedBible = bus.getSnapshot().state;
        const curBundle = exportDualTrack(runtime.store, {
          docId: curKey,
          shadowState: sharedBible,
        });
        await adapter.save(curKey, curBundle).catch(() => undefined);

        const nextSaved = await adapter.load(nextKey).catch(() => null);
        for (const b of runtime.store.getBlocks()) {
          runtime.store.deleteBlock(b.id, false, 'switch-chapter');
        }
        if (nextSaved) {
          const temp = new LoroCadratStore({ peerId: 999999n });
          importDualTrack(temp, nextSaved);
          for (const b of temp.getBlocks()) {
            const newId = runtime.store.createBlock(b.text, {
              type: b.type,
              attrs: b.attrs,
              commit: false,
              origin: 'switch-chapter',
            });
            let pos = 0;
            for (const run of b.runs) {
              const end = pos + run.text.length;
              if (run.marks?.bold) runtime.store.setMark(newId, pos, end, 'bold', true, false);
              if (run.marks?.italic) runtime.store.setMark(newId, pos, end, 'italic', true, false);
              if (run.marks?.strike) runtime.store.setMark(newId, pos, end, 'strike', true, false);
              if (run.marks?.underline) runtime.store.setMark(newId, pos, end, 'underline', true, false);
              if (run.marks?.code) runtime.store.setMark(newId, pos, end, 'code', true, false);
              if (run.marks?.highlight) runtime.store.setMark(newId, pos, end, 'highlight', run.marks.highlight, false);
              if (run.marks?.subscript) runtime.store.setMark(newId, pos, end, 'subscript', true, false);
              if (run.marks?.superscript) runtime.store.setMark(newId, pos, end, 'superscript', true, false);
              if (run.marks?.color) runtime.store.setMark(newId, pos, end, 'color', run.marks.color, false);
              if (run.marks?.link) runtime.store.setMark(newId, pos, end, 'link', run.marks.link, false);
              if (run.marks?.entity) runtime.store.setMark(newId, pos, end, 'entity', run.marks.entity, false);
              pos = end;
            }
          }
          runtime.store.commit('switch-chapter');
        } else if (nextId === 'ch38') {
          seedChapter38(runtime.store);
        } else {
          seedDefaultChapter(runtime.store);
          runtime.store.commit('switch-chapter');
        }
        activeChapterRef.current = nextId;
        setActiveChapter(nextId);
        setReconcileReport(null);
        bus.analyze(runtime.store.getBlocks());
      };

      (window as unknown as Record<string, unknown>).__cadratWorkbench = {
        editor: runtime.editor,
        store: runtime.store,
        presence,
        syncSession,
        proposals: runtime.proposals,
        shadowBus: bus,
        getView: () => viewRef.current,
        flushSave: () => auto.flushNow(),
        createCheckpoint,
        restoreCheckpoint,
        getCheckpoints: () => checkpointsRef.current,
        triggerSlash: runSlashCommand,
        startAiStream: runAiStream,
        abortAi: () => abortRef.current?.abort(),
        switchChapter,
        resetDemo: async () => {
          await adapter.remove(DOC_ID);
          await adapter.remove(CHAPTER_KEYS.ch38);
          activeChapterRef.current = 'ch37';
          setActiveChapter('ch37');
          setReconcileReport(null);
          for (const b of runtime.store.getBlocks()) {
            runtime.store.deleteBlock(b.id, false);
          }
          seedDefaultChapter(runtime.store);
          runtime.store.commit('reset');
          await auto.flushNow();
        },
        loadLongNovel: (count = 1500) => {
          for (const b of runtime.store.getBlocks()) {
            runtime.store.deleteBlock(b.id, false);
          }
          for (const item of generateLongNovelBlocks(count)) {
            runtime.store.createBlock(item.text, {
              type: item.type,
              attrs: item.level ? { level: item.level } : undefined,
              commit: false,
            });
          }
          runtime.store.commit('load-long-novel');
          setVirtualMode(true);
        },
        getMountedBlockCount: () => viewRef.current?.getMountedBlockCount() ?? 0,
      };

    };

    void init();

    return () => {
      cancelled = true;
      abortRef.current?.abort();
      unsubSyncStatus?.();
      unsubSyncStatus = undefined;
      unsubPresence?.();
      unsubPresence = undefined;
      syncRef.current?.destroy();
      syncRef.current = null;
      presence.destroy();
      autoSaveRef.current?.dispose();
      autoSaveRef.current = null;
      busRef.current?.destroy();
      busRef.current = null;
      delete (window as unknown as Record<string, unknown>).__cadratWorkbench;
    };
  }, [runtime]);

  const expandSceneBeat = async (block: BlockNode) => {
    await runAiStream('expand_beat', block.id, 0, block.length);
  };

  const customBlockRenderers = useMemo<Record<string, CustomBlockRenderer>>(
    () => ({
      'scene-beat': (block, host) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'wb-beat-btn';
        btn.textContent = '节拍展开为正文';
        btn.addEventListener('click', () => {
          void expandSceneBeat(block);
        });
        host.append(btn);
      },
    }),
    [runtime],
  );

  const handleMouseOver = (ev: React.MouseEvent) => {
    const target = ev.target as HTMLElement | null;
    const entityEl = target?.closest<HTMLElement>('.cadrat-entity');
    if (!entityEl) {
      if (tooltip) setTooltip(null);
      return;
    }
    const entityId = entityEl.dataset.entity ?? '';
    const rect = entityEl.getBoundingClientRect();
    const cur = bibleRef.current;

    if (entityId === 'char:linyuan' && cur.characters.linyuan) {
      const lin = cur.characters.linyuan;
      setTooltip({
        x: rect.left,
        y: rect.bottom + 6,
        title: `角色：${lin.name} (${lin.status})`,
        body: `伤势：${lin.injuries.join('、') || '无'}\n已知秘密：${lin.knownSecrets.join('、')}`,
      });
    } else if (entityId === 'prop:jade' && cur.items.jade) {
      setTooltip({
        x: rect.left,
        y: rect.bottom + 6,
        title: `道具：${cur.items.jade.name}`,
        body: `当前持有人：${cur.items.jade.owner}`,
      });
    }
  };

  const handleExport = () => {
    const bundle = exportDualTrack(runtime.store, {
      docId: DOC_ID,
      shadowState: busRef.current?.getSnapshot().state ?? bible,
    });
    setExportData({
      md: bundle.markdown,
      sidecar: JSON.stringify(bundle.sidecar, null, 2),
    });
    setShowExport(true);
  };

  const handleLoadLongNovel = () => {
    const api = (window as unknown as { __cadratWorkbench?: { loadLongNovel: (n: number) => void } })
      .__cadratWorkbench;
    api?.loadLongNovel(1500);
  };

  const proposeQuickFix = (d: Diagnostic) => {
    if (!d.quickFix) return;
    const p = runtime.proposals.startInlinePatch({
      blockId: d.blockId,
      startOffset: d.start,
      endOffset: d.end,
      reason: d.quickFix.reason ?? d.message,
      provenance: {
        source: d.source ?? 'shadow-linter',
        ruleId: d.ruleId,
        promptSummary: d.quickFix.label,
      },
    });
    runtime.proposals.appendChunk(p.id, d.quickFix.replacement);
    runtime.proposals.finishStreaming(p.id);
  };

  const outlineBlocks = snap.blocks.filter((b) => b.type === 'heading').slice(0, 40);

  return (
    <div className="wb-shell">
      <header className="wb-topbar">
        <div className="wb-brand">
          <h1 className="wb-brand-title">Cadrat Playground · 长文创作工作台</h1>
          <span className="wb-brand-tag">v1.1</span>
        </div>
        <div className="wb-top-actions">
          <span className="wb-status-line" data-testid="sync-status">
            协同：{syncStatus}（远端 {remotePresences.length}）
          </span>
          <span className="wb-status-line" data-testid="save-status">{saveStatus}</span>
          <button
            type="button"
            className="wb-btn"
            data-testid="toggle-byok"
            onClick={() => setShowByok((v) => !v)}
          >
            模型设置
          </button>
          <button
            type="button"
            className="wb-btn"
            onClick={() => void autoSaveRef.current?.flushNow()}
          >
            立即保存
          </button>
          <button type="button" className="wb-btn" onClick={handleExport}>
            导出 .md + .cadrat
          </button>
          <button type="button" className="wb-btn" onClick={handleLoadLongNovel}>
            压测 1,500 块虚拟滚动
          </button>
        </div>
      </header>

      <div className="wb-main">
        <aside className="wb-rail">
          <div className="wb-section">
            <h2 className="wb-section-title">章节切换（共享设定图谱）</h2>
            <div className="wb-chapter-tabs">
              <button
                type="button"
                className={`wb-btn${activeChapter === 'ch37' ? ' active' : ''}`}
                data-chapter-id="ch37"
                onClick={() => {
                  const api = (window as unknown as { __cadratWorkbench?: { switchChapter: (id: 'ch37' | 'ch38') => Promise<void> } }).__cadratWorkbench;
                  void api?.switchChapter('ch37');
                }}
              >
                第 37 章
              </button>
              <button
                type="button"
                className={`wb-btn${activeChapter === 'ch38' ? ' active' : ''}`}
                data-chapter-id="ch38"
                onClick={() => {
                  const api = (window as unknown as { __cadratWorkbench?: { switchChapter: (id: 'ch37' | 'ch38') => Promise<void> } }).__cadratWorkbench;
                  void api?.switchChapter('ch38');
                }}
              >
                第 38 章
              </button>
            </div>
          </div>

          <div className="wb-section">
            <h2 className="wb-section-title">目录大纲 ({snap.blocks.length} 块)</h2>
            {outlineBlocks.map((h) => (
              <button
                key={h.id}
                type="button"
                className={`wb-outline-btn level-${h.attrs.level ?? 1}`}
                onClick={() => viewRef.current?.focusBlock(h.id, 0)}
              >
                {h.text || '（无标题）'}
              </button>
            ))}
          </div>

          <div className="wb-section">
            <h2 className="wb-section-title">版本快照 / 时间旅行</h2>
            <button
              type="button"
              className="wb-btn"
              style={{ width: '100%', marginBottom: 8 }}
              data-testid="create-checkpoint"
              onClick={() => {
                const nextIdx = checkpoints.length + 1;
                setCheckpoints((prev) => [
                  {
                    id: `cp-${Date.now()}-${nextIdx}`,
                    label: `v${nextIdx}`,
                    createdAt: new Date().toISOString(),
                    frontier: runtime.store.getFrontier(),
                  },
                  ...prev,
                ]);
              }}
            >
              创建版本快照
            </button>
            {checkpoints.map((cp) => {
              const diffs = runtime.store.diffFromFrontier
                ? runtime.store.diffFromFrontier(cp.frontier)
                : [];
              const added = diffs.filter((d) => d.kind === 'added').length;
              const modified = diffs.filter((d) => d.kind === 'modified').length;
              const removed = diffs.filter((d) => d.kind === 'removed').length;
              return (
                <div key={cp.id} className="wb-card">
                  <div className="wb-card-title">
                    {cp.label} · {cp.createdAt.slice(11, 19)}
                  </div>
                  <div className="wb-card-meta" data-checkpoint-diff={cp.id}>
                    +{added} / ~{modified} / -{removed}
                  </div>
                  <button
                    type="button"
                    className="wb-btn"
                    style={{ marginTop: 4 }}
                    data-restore-checkpoint={cp.id}
                    onClick={() => runtime.store.restoreFrontier?.(cp.frontier, 'restore-checkpoint')}
                  >
                    恢复此版本
                  </button>
                </div>
              );
            })}
          </div>

          <div className="wb-section">
            <h2 className="wb-section-title">外部 .md 对账导入</h2>
            <div className="wb-reconcile-actions">
              <button
                type="button"
                className="wb-btn"
                data-testid="load-current-md"
                onClick={() => {
                  const bundle = exportDualTrack(runtime.store, { docId: CHAPTER_KEYS[activeChapter] });
                  setReconcileMd(bundle.markdown);
                  setReconcileReport(null);
                }}
              >
                读取当前 .md
              </button>
              <button
                type="button"
                className="wb-btn primary"
                data-testid="reconcile-import"
                disabled={!reconcileMd.trim()}
                onClick={() => {
                  const rep = reconcileExternalMarkdown(runtime.store, reconcileMd);
                  setReconcileReport(rep);
                }}
              >
                无损对账导入
              </button>
            </div>
            <textarea
              className="wb-textarea"
              data-testid="reconcile-md-input"
              aria-label="外部 Markdown 对账内容"
              placeholder="在此粘贴或编辑外部 Markdown..."
              value={reconcileMd}
              onChange={(e) => setReconcileMd(e.target.value)}
            />
            {reconcileMd.trim() && (
              <div className="wb-status-line" data-testid="drift-status" style={{ marginTop: 4 }}>
                {(() => {
                  const d = detectExternalMarkdownDrift(runtime.store, reconcileMd);
                  return d.drifted ? `检测到外部变更（${d.changedLines} 行差异）` : '与当前文档一致';
                })()}
              </div>
            )}
            {reconcileReport && (
              <div className="wb-card-meta" data-testid="reconcile-report" style={{ marginTop: 4 }}>
                未变 {reconcileReport.unchanged} / 更新 {reconcileReport.updated} / 新增{' '}
                {reconcileReport.inserted} / 删除 {reconcileReport.deleted}（保留 ID{' '}
                {reconcileReport.preservedBlockIds.length}）
              </div>
            )}
          </div>

          {showExport && exportData && (
            <div className="wb-section">
              <h2 className="wb-section-title">双轨导出预览</h2>
              <div className="wb-status-line">.md（Git 友好）</div>
              <pre className="wb-export-pre">{exportData.md}</pre>
              <div className="wb-status-line" style={{ marginTop: 8 }}>.cadrat/sidecar.json</div>
              <pre className="wb-export-pre">{exportData.sidecar.slice(0, 600)}…</pre>
            </div>
          )}
        </aside>

        <main className="wb-center">
          <div className="wb-toolbar" role="toolbar" aria-label="编辑格式工具栏">
            <button
              type="button"
              className="wb-btn compact"
              title="Bold"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('bold')}
            >
              <strong>B</strong>
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Italic"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('italic')}
            >
              <em>I</em>
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Underline"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('underline')}
            >
              <u>U</u>
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Strikethrough"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('strike')}
            >
              <s>S</s>
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Highlight"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('highlight')}
            >
              H
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Inline code"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('code')}
            >
              <code>&lt;/&gt;</code>
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Subscript"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('subscript')}
            >
              x<sub>2</sub>
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Superscript"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.toggleMarkOnSelection('superscript')}
            >
              x<sup>2</sup>
            </button>
            <span className="wb-toolbar-sep" />
            <button
              type="button"
              className="wb-btn compact"
              title="Align left"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.setAlignOnSelection('left')}
            >
              L
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Align center"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.setAlignOnSelection('center')}
            >
              C
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Align right"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => viewRef.current?.setAlignOnSelection('right')}
            >
              R
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Outdent (Shift+Tab)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const sel = viewRef.current?.getSelection();
                if (sel) runtime.editor.outdentBlock(sel.blockId);
              }}
            >
              ←
            </button>
            <button
              type="button"
              className="wb-btn compact"
              title="Indent (Tab)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const sel = viewRef.current?.getSelection();
                if (sel) runtime.editor.indentBlock(sel.blockId);
              }}
            >
              →
            </button>
            <span className="wb-toolbar-sep" />
            <select
              className="wb-select"
              data-testid="insert-block-select"
              defaultValue=""
              aria-label="插入块"
              onChange={(e) => {
                const val = e.target.value as SlashCommandId | '';
                e.target.value = '';
                if (!val) return;
                const sel = viewRef.current?.getSelection();
                runSlashCommand(val, sel?.blockId);
              }}
            >
              <option value="">+ 插入块</option>
              {SLASH_ITEMS.filter((it) => it.id !== 'continue').map((it) => (
                <option key={it.id} value={it.id}>
                  {it.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="wb-btn compact"
              disabled={!snap.canUndo}
              onClick={() => runtime.editor.undo()}
            >
              Undo
            </button>
            <button
              type="button"
              className="wb-btn compact"
              disabled={!snap.canRedo}
              onClick={() => runtime.editor.redo()}
            >
              Redo
            </button>
            <input
              className="wb-search"
              type="text"
              aria-label="搜索高亮"
              value={search}
              placeholder="搜索高亮（0 DOM 侵入）"
              onChange={(e) => {
                setSearch(e.target.value);
                runtime.editor.setSearchQuery(e.target.value);
              }}
            />
            {aiStreaming && (
              <button
                type="button"
                className="wb-btn primary"
                data-testid="abort-ai"
                onClick={() => abortRef.current?.abort()}
              >
                停止生成
              </button>
            )}
          </div>
          {showByok && (
            <div className="wb-byok-bar" data-testid="byok-drawer">
              <label>
                <input
                  type="checkbox"
                  checked={byok.enabled}
                  onChange={(e) => setByok((p) => ({ ...p, enabled: e.target.checked }))}
                />{' '}
                启用 BYOK（仅内存持有，不落盘）
              </label>
              <input
                type="text"
                aria-label="Base URL"
                placeholder="Base URL（如 https://api.openai.com/v1）"
                value={byok.baseUrl}
                onChange={(e) => setByok((p) => ({ ...p, baseUrl: e.target.value }))}
              />
              <input
                type="text"
                aria-label="Model"
                placeholder="Model"
                value={byok.model}
                onChange={(e) => setByok((p) => ({ ...p, model: e.target.value }))}
              />
              <input
                type="password"
                aria-label="API Key"
                placeholder="API Key"
                value={byok.apiKey}
                onChange={(e) => setByok((p) => ({ ...p, apiKey: e.target.value }))}
              />
            </div>
          )}
          {aiError && <div className="wb-card error" style={{ margin: '8px 16px 0' }}>{aiError}</div>}

          <div
            ref={scrollRef}
            className="wb-scroll"
            onMouseOver={handleMouseOver}
            onMouseLeave={() => setTooltip(null)}
          >
            <div className="wb-paper">
              {ready && (
                <CadratEditorView
                  editor={runtime.editor}
                  proposals={runtime.proposals}
                  proposalContainer={proposalHostRef.current}
                  remotePresences={remotePresences}
                  customBlockRenderers={customBlockRenderers}
                  showAnchorLabels={!virtualMode}
                  virtualScroll={
                    virtualMode && scrollRef.current
                      ? { container: scrollRef.current, estimatedRowHeight: 56, overscan: 10 }
                      : undefined
                  }
                  onSlashTrigger={(ctx) => setSlashCtx(ctx)}
                  onSelectionChange={(ctx) => setSelCtx(ctx)}
                  onViewReady={(v) => {
                    viewRef.current = v;
                  }}
                />
              )}
            </div>
            <div ref={proposalHostRef} className="wb-proposal-host" />
          </div>
        </main>

        <aside className="wb-rail right">
          <div className="wb-section">
            <h2 className="wb-section-title">影子设定图谱 (Web Worker)</h2>
            {Object.values(bible.characters).map((ch) => (
              <div key={ch.name} className="wb-card">
                <div className="wb-card-title">{ch.name} · {ch.status}</div>
                <div>伤势：{ch.injuries.join('、') || '无'}</div>
                <div>已知：{ch.knownSecrets.join('、') || '无'}</div>
              </div>
            ))}
            {Object.values(bible.items).map((item) => (
              <div key={item.name} className="wb-card">
                <div className="wb-card-title">道具：{item.name}</div>
                <div>持有人：{item.owner}</div>
              </div>
            ))}
            <div className="wb-card">
              <div className="wb-card-title">待回收伏笔 ({bible.foreshadowings.length})</div>
              <div>{bible.foreshadowings.join('、') || '已全部回收'}</div>
            </div>
          </div>

          <div className="wb-section">
            <h2 className="wb-section-title">状态变更提案 ({pendingDiffs.length})</h2>
            {pendingDiffs.map((diff) => (
              <div key={diff.id} className="wb-card diff" data-diff-id={diff.id}>
                <div className="wb-card-title">
                  {diff.entityId}.{diff.field}
                </div>
                <div>
                  {String(diff.before)} → {String(diff.after)}
                </div>
                <div className="wb-card-meta">证据：{diff.evidence}</div>
                <div style={{ display: 'flex', gap: 6, marginTop: 6 }}>
                  <button
                    type="button"
                    className="wb-btn primary"
                    onClick={() => busRef.current?.acceptStateDiff(diff.id)}
                  >
                    确认写回
                  </button>
                  <button
                    type="button"
                    className="wb-btn"
                    onClick={() => busRef.current?.rejectStateDiff(diff.id)}
                  >
                    忽略
                  </button>
                </div>
              </div>
            ))}
          </div>

          <div className="wb-section">
            <h2 className="wb-section-title">防吃书诊断 ({snap.diagnostics.length})</h2>
            {snap.diagnostics.map((d) => (
              <div key={d.id} className={`wb-card ${d.severity}`}>
                <div className="wb-card-title">{d.ruleId}</div>
                <div>{d.message}</div>
                {d.quickFix && (
                  <div style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="wb-btn primary"
                      data-quickfix-rule={d.ruleId}
                      onClick={() => proposeQuickFix(d)}
                    >
                      一键修复：{d.quickFix.label}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </aside>
      </div>

      {tooltip && (
        <div
          className="wb-tooltip"
          style={{ left: tooltip.x, top: tooltip.y }}
          role="tooltip"
        >
          <strong>{tooltip.title}</strong>
          <div style={{ whiteSpace: 'pre-wrap' }}>{tooltip.body}</div>
        </div>
      )}

      {slashCtx && (
        <div
          className="wb-float-menu"
          data-testid="slash-menu"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 220, slashCtx.rect?.left ?? 160)),
            top: Math.max(72, (slashCtx.rect?.bottom ?? 120) + 6),
          }}
        >
          {SLASH_ITEMS.filter((it) => {
            const q = slashCtx.query.trim().toLowerCase();
            return !q || it.label.toLowerCase().includes(q) || it.keywords.includes(q);
          }).map((it) => (
            <button
              key={it.id}
              type="button"
              data-slash-cmd={it.id}
              onClick={() => runSlashCommand(it.id, slashCtx.blockId)}
            >
              {it.label}
            </button>
          ))}
        </div>
      )}

      {selCtx && selCtx.end > selCtx.start && (
        <div
          className="wb-float-bar"
          data-testid="selection-bar"
          style={{
            left: Math.max(12, Math.min(window.innerWidth - 420, selCtx.rect?.left ?? 220)),
            top: Math.max(72, (selCtx.rect?.top ?? 140) - 40),
          }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            data-testid="sel-ai-rewrite"
            onClick={() =>
              void runAiStream('rewrite', selCtx.blockId, selCtx.start, selCtx.end)
            }
          >
            AI 润色
          </button>
          <button
            type="button"
            data-testid="sel-ai-tighten"
            onClick={() =>
              void runAiStream('tighten', selCtx.blockId, selCtx.start, selCtx.end)
            }
          >
            AI 精简
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('bold')}>
            B
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('italic')}>
            I
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('underline')}>
            U
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('strike')}>
            S
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('highlight')}>
            H
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('code')}>
            &lt;/&gt;
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('subscript')}>
            x₂
          </button>
          <button type="button" onClick={() => viewRef.current?.toggleMarkOnSelection('superscript')}>
            x²
          </button>
          <button type="button" onClick={() => viewRef.current?.setAlignOnSelection('left')}>
            L
          </button>
          <button type="button" onClick={() => viewRef.current?.setAlignOnSelection('center')}>
            C
          </button>
          <button type="button" onClick={() => viewRef.current?.setAlignOnSelection('right')}>
            R
          </button>
        </div>
      )}
    </div>
  );
}
