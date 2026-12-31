<script setup lang="ts">
import '@cadrat/dom/styles.css';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { CadratProposalStore } from '@cadrat/ai';
import type { BlockType, CadratEditor, ToggleableInlineMark } from '@cadrat/core';
import type { LoroCadratStore, LoroPresenceStore } from '@cadrat/crdt-loro';
import type { SlashTriggerContext } from '@cadrat/dom';
import type { FictionBible, ShadowStateBus, StateDiffProposal } from '@cadrat/state';
import type { CadratEditorElement } from '@cadrat/wc';

const ready = ref(false);
const errorMsg = ref('');
const highlightSupported = ref(false);
const moveBeforeSupported = ref(false);
const linterEnabled = ref(true);
const remotePresenceActive = ref(false);
const searchTerm = ref('青玉佩');
const anchoredMarkdown = ref('');
const peerBMarkdown = ref('');
const diagnosticCount = ref(0);
const pendingDiffs = ref<StateDiffProposal[]>([]);
const bibleSummary = ref('');
const canUndo = ref(false);
const canRedo = ref(false);
const slashCtx = ref<SlashTriggerContext | null>(null);

const editorElRef = ref<CadratEditorElement | null>(null);
const proposalHostRef = ref<HTMLElement | null>(null);

let peerA: LoroCadratStore | null = null;
let peerB: LoroCadratStore | null = null;
let presenceA: LoroPresenceStore | null = null;
let presenceB: LoroPresenceStore | null = null;
let editor: CadratEditor | null = null;
let proposals: CadratProposalStore | null = null;
let shadowBus: ShadowStateBus<FictionBible> | null = null;
let unsubSync: (() => void) | null = null;
let unsubPeerB: (() => void) | null = null;
let unsubPresence: (() => void) | null = null;
let unsubShadow: (() => void) | null = null;
let unsubEditor: (() => void) | null = null;
let serializeFn: ((blocks: any[]) => string) | null = null;
let lastSlash: SlashTriggerContext | null = null;

function formatBible(bible: FictionBible): string {
  const lin = bible.characters.linyuan;
  const jade = bible.items.jade;
  return `林渊: ${lin?.status ?? '?'} (${lin?.injuries.join('、') || '无伤'}) · 青玉佩持有人: ${jade?.owner ?? '?'}`;
}

function refreshPanels() {
  if (!editor || !peerB) return;
  anchoredMarkdown.value = editor.toAnchoredMarkdown();
  peerBMarkdown.value = serializeFn ? serializeFn(peerB.getBlocks()) : '';
  diagnosticCount.value = editor.getDiagnostics().length;
  canUndo.value = editor.canUndo();
  canRedo.value = editor.canRedo();
  if (shadowBus) {
    const snap = shadowBus.getSnapshot();
    pendingDiffs.value = snap.pendingDiffs;
    bibleSummary.value = formatBible(snap.state);
  }
}

function onSearchInput() {
  editor?.setSearchQuery(searchTerm.value);
}

function toggleLinter() {
  linterEnabled.value = !linterEnabled.value;
  if (!editor || !shadowBus) return;
  if (linterEnabled.value) {
    shadowBus.bindToEditor(editor);
  } else {
    shadowBus.unbindEditor();
    editor.setDiagnostics([]);
  }
  refreshPanels();
}

function toggleInline(mark: ToggleableInlineMark) {
  editorElRef.value?.view?.toggleMarkOnSelection(mark);
  refreshPanels();
}

function setCurrentBlockType(type: BlockType) {
  const view = editorElRef.value?.view;
  if (!editor || !view) return;
  const sel = view.getSelection();
  const blockId = sel?.blockId ?? editor.getBlocks()[0]?.id;
  if (!blockId) return;
  const attrs =
    type === 'heading'
      ? { level: 2 as const }
      : type === 'task'
        ? { checked: false }
        : type === 'callout'
          ? { tone: 'info' as const }
          : type === 'math'
            ? { display: 'block' as const }
            : {};
  editor.setBlockType(blockId, type, attrs);
  view.focusBlock(blockId, sel?.start ?? 0);
}

function insertDemoBlock(kind: 'divider' | 'table' | 'details' | 'callout' | 'math' | 'code') {
  const view = editorElRef.value?.view;
  if (!editor || !view) return;
  const sel = view.getSelection();
  const blocks = editor.getBlocks();
  const afterId = sel?.blockId ?? blocks[blocks.length - 1]?.id;
  if (kind === 'divider') {
    const res = editor.insertDivider(afterId);
    view.focusBlock(res.nextBlockId, 0);
  } else if (kind === 'table') {
    const id = editor.insertTable(afterId, { rows: 2, cols: 3, headerRow: true });
    view.focusBlock(id, 0);
  } else if (kind === 'details') {
    const res = editor.insertDetails(afterId, '折叠章节说明', { open: true, initialChildText: '可展开或收起的子块内容。' });
    view.focusBlock(res.childId, 0);
  } else if (kind === 'callout') {
    const id = editor.insertCallout(afterId, '提示信息：支持 5 种语义色调。', 'tip');
    view.focusBlock(id, 0);
  } else if (kind === 'math') {
    const id = editor.insertMath(afterId, 'E = mc^2');
    view.focusBlock(id, 0);
  } else {
    const id = editor.insertBlockAfter(afterId ?? blocks[0]!.id, {
      type: 'code',
      attrs: { language: 'ts' },
      text: 'const cadrat = true;',
    });
    view.focusBlock(id, 0);
  }
}

function moveCurrentBlock(delta: -1 | 1) {
  const view = editorElRef.value?.view;
  if (!editor || !view) return;
  const blocks = editor.getBlocks();
  const sel = view.getSelection();
  const idx = sel ? blocks.findIndex((b) => b.id === sel.blockId) : -1;
  if (idx === -1) return;
  const target = idx + delta;
  if (target < 0 || target >= blocks.length) return;
  const blockId = blocks[idx]!.id;
  editor.moveBlock(blockId, target);
  view.focusBlock(blockId, sel?.start ?? 0);
}

function toggleRemotePresence() {
  if (!presenceA || !presenceB || !editor || !editorElRef.value) return;
  remotePresenceActive.value = !remotePresenceActive.value;
  if (remotePresenceActive.value) {
    const b1 = editor.getBlocks()[1];
    if (b1) {
      presenceB.setLocalPresence({
        name: '苏晚照',
        color: '#6d28d9',
        blockId: b1.id,
        anchorOffset: 9,
        focusOffset: 17,
      });
      presenceA.apply(presenceB.encodeAll());
    }
  } else {
    presenceB.clearLocalPresence();
    presenceA.apply(presenceB.encodeAll());
  }
}

async function triggerAiProposal() {
  if (!editor || !proposals) return;
  const proseBlock = editor.getBlocks()[1];
  if (!proseBlock) return;
  const targetSlice = '微微发烫';
  const start = proseBlock.text.indexOf(targetSlice);
  if (start === -1) return;
  const p = proposals.startInlinePatch({
    blockId: proseBlock.id,
    startOffset: start,
    endOffset: start + targetSlice.length,
    reason: '强化触感描写',
    provenance: { source: 'ai-draft', ruleId: 'style/sensory', promptSummary: '细节增强' },
  });
  for (const chunk of ['烫得', '几乎灼穿', '丝帛内袋']) {
    proposals.appendChunk(p.id, chunk);
    await new Promise((r) => setTimeout(r, 20));
  }
  proposals.finishStreaming(p.id);
}

function simulateHealPlot() {
  if (!editor) return;
  const last = editor.getBlocks()[editor.getBlocks().length - 1];
  if (!last) return;
  const newId = editor.store.createBlock('林渊调息三日，左肩暗伤终于痊愈。', {
    type: 'paragraph',
    index: last.index + 1,
  });
  editorElRef.value?.view?.focusBlock(newId, 0);
}

function acceptDiff(diffId: string) {
  shadowBus?.acceptStateDiff(diffId);
  refreshPanels();
}

function rejectDiff(diffId: string) {
  shadowBus?.rejectStateDiff(diffId);
  refreshPanels();
}

function doUndo() {
  editor?.undo();
}

function doRedo() {
  editor?.redo();
}

function onSlashEvent(ev: Event) {
  const detail = (ev as CustomEvent<SlashTriggerContext | null>).detail;
  lastSlash = detail;
  slashCtx.value = detail;
}

function seedDemo() {
  if (!peerA || !peerB) return;
  peerA.createBlock('第三十七章 残碑与青玉佩', {
    type: 'heading',
    attrs: { level: 2 },
    commit: false,
  });
  const prose = '雨丝斜织在石阶上，林渊按住左肩暗伤，袖中青玉佩微微发烫。';
  const b2 = peerA.createBlock(prose, { commit: false });
  const linIdx = prose.indexOf('林渊');
  const jadeIdx = prose.indexOf('青玉佩');
  if (linIdx !== -1) peerA.setMark(b2, linIdx, linIdx + 2, 'entity', 'char:linyuan', false);
  if (jadeIdx !== -1) peerA.setMark(b2, jadeIdx, jadeIdx + 3, 'entity', 'prop:jade', false);
  peerA.createBlock('核对本场时间线：距白沙矶夜渡已过三日。', {
    type: 'task',
    attrs: { checked: false },
    commit: false,
  });
  peerA.createBlock('若在此处让他跃起挥剑，将触发防吃书规则（红波浪线）。', {
    type: 'quote',
    commit: false,
  });
  peerA.commit('seed');
  peerB.importUpdate(peerA.exportSnapshot());
}

onMounted(async () => {
  try {
    const [
      { CadratEditor, serializeAnchoredMarkdown },
      { LoroCadratStore, LoroPresenceStore },
      { supportsCustomHighlights, supportsMoveBefore },
      { CadratProposalStore },
      { ShadowStateBus, createFictionContinuityProjector },
      { defineCadratElement },
    ] = await Promise.all([
      import('@cadrat/core'),
      import('@cadrat/crdt-loro'),
      import('@cadrat/dom'),
      import('@cadrat/ai'),
      import('@cadrat/state'),
      import('@cadrat/wc'),
    ]);

    defineCadratElement('cadrat-editor');
    highlightSupported.value = supportsCustomHighlights();
    moveBeforeSupported.value = supportsMoveBefore();
    serializeFn = serializeAnchoredMarkdown;

    peerA = new LoroCadratStore({ peerId: 1n });
    peerB = new LoroCadratStore({ peerId: 2n });
    presenceA = new LoroPresenceStore('peer-a');
    presenceB = new LoroPresenceStore('peer-b');
    editor = new CadratEditor(peerA);
    proposals = new CadratProposalStore(peerA);
    shadowBus = new ShadowStateBus(createFictionContinuityProjector());

    unsubSync = peerA.subscribeLocalUpdates((bytes) => {
      peerB?.importUpdate(bytes);
    });
    unsubPeerB = peerB.subscribe(() => {
      peerBMarkdown.value = serializeFn ? serializeFn(peerB!.getBlocks()) : '';
    });
    unsubPresence = presenceA.subscribe(() => {
      if (editorElRef.value) {
        editorElRef.value.remotePresences = presenceA!.getRemotePresences();
      }
    });

    seedDemo();
    editor.setSearchQuery(searchTerm.value);

    const el = editorElRef.value;
    if (el) {
      el.showAnchorLabels = true;
      el.eagerBlockCount = 20;
      el.proposalContainer = proposalHostRef.value;
      el.editor = editor;
      el.proposals = proposals;
    }

    unsubShadow = shadowBus.subscribe(() => refreshPanels());
    shadowBus.bindToEditor(editor);

    unsubEditor = editor.subscribe(() => {
      refreshPanels();
    });

    ready.value = true;
    refreshPanels();

    (window as unknown as Record<string, unknown>).__cadratDemo = {
      editor,
      view: el?.view ?? null,
      peerA,
      peerB,
      proposals,
      shadowBus,
      presenceA,
      presenceB,
      capabilities: {
        customHighlight: highlightSupported.value,
        moveBefore: moveBeforeSupported.value,
      },
      getPeerBMarkdown: () => (peerB ? serializeAnchoredMarkdown(peerB.getBlocks()) : ''),
      getLastSlash: () => lastSlash,
      triggerPasteHtml: (html: string) => el?.view?.pasteHtml(html) ?? false,
      refreshPanels,
    };
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
});

onBeforeUnmount(() => {
  unsubEditor?.();
  unsubShadow?.();
  unsubPresence?.();
  unsubPeerB?.();
  unsubSync?.();
  shadowBus?.destroy();
  presenceA?.destroy();
  presenceB?.destroy();
  editor?.destroy();
  delete (window as unknown as Record<string, unknown>).__cadratDemo;
});
</script>

<template>
  <div class="cadrat-demo">
    <p v-if="errorMsg" class="demo-err">Failed to initialize Cadrat kernel: {{ errorMsg }}</p>
    <p v-show="!ready && !errorMsg" class="demo-loading">Initializing @cadrat/core + Loro CRDT (WASM)…</p>

    <div v-show="ready">
      <div class="demo-toolbar" role="toolbar" aria-label="Editor formatting toolbar">
        <button type="button" class="demo-btn" @mousedown.prevent @click="toggleInline('bold')"><strong>B</strong></button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="toggleInline('italic')"><em>I</em></button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="toggleInline('underline')"><u>U</u></button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="toggleInline('strike')"><s>S</s></button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="toggleInline('highlight')">H</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="toggleInline('code')"><code>&lt;/&gt;</code></button>
        <span class="demo-sep" />
        <button type="button" class="demo-btn" @mousedown.prevent @click="setCurrentBlockType('heading')">H2</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="setCurrentBlockType('bullet')">Bullet</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="setCurrentBlockType('ordered')">Ordered</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="setCurrentBlockType('task')">Task</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="setCurrentBlockType('quote')">Quote</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="insertDemoBlock('code')">Code</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="insertDemoBlock('divider')">Divider</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="insertDemoBlock('table')">Table</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="insertDemoBlock('details')">Details</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="insertDemoBlock('callout')">Callout</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="insertDemoBlock('math')">Math</button>
        <span class="demo-sep" />
        <button type="button" class="demo-btn" @mousedown.prevent @click="moveCurrentBlock(-1)">Move ↑</button>
        <button type="button" class="demo-btn" @mousedown.prevent @click="moveCurrentBlock(1)">Move ↓</button>
        <span class="demo-sep" />
        <button type="button" class="demo-btn" :disabled="!canUndo" @mousedown.prevent @click="doUndo">Undo</button>
        <button type="button" class="demo-btn" :disabled="!canRedo" @mousedown.prevent @click="doRedo">Redo</button>
      </div>

      <div class="demo-controls">
        <label class="demo-label">
          Search (0-DOM):
          <input v-model="searchTerm" type="text" class="demo-input" @input="onSearchInput" />
        </label>
        <button type="button" class="demo-btn" :class="{ active: linterEnabled }" @click="toggleLinter">
          Continuity Linter: {{ linterEnabled ? `ON (${diagnosticCount})` : 'OFF' }}
        </button>
        <button type="button" class="demo-btn" @click="triggerAiProposal">AI 流式改写提案</button>
        <button type="button" class="demo-btn" @click="simulateHealPlot">模拟剧情：暗伤痊愈</button>
        <button type="button" class="demo-btn" :class="{ active: remotePresenceActive }" @click="toggleRemotePresence">
          Peer B 远程选区: {{ remotePresenceActive ? 'ON' : 'OFF' }}
        </button>
      </div>

      <div class="demo-badges">
        <span class="demo-pill" :class="highlightSupported ? 'ok' : 'warn'">
          CSS.highlights: {{ highlightSupported ? 'active' : 'fallback' }}
        </span>
        <span class="demo-pill" :class="moveBeforeSupported ? 'ok' : 'warn'">
          moveBefore: {{ moveBeforeSupported ? 'native' : 'insertBefore fallback' }}
        </span>
        <span class="demo-pill ok">&lt;cadrat-editor&gt; Light DOM</span>
        <span v-if="slashCtx" class="demo-pill info">Slash active: /{{ slashCtx.query }}</span>
      </div>

      <div class="demo-editor-box">
        <cadrat-editor ref="editorElRef" @cadrat-slash="onSlashEvent" />
      </div>

      <!-- Proposal review widgets stay outside .cadrat-surface so DOM mutation count stays 0 -->
      <div ref="proposalHostRef" class="demo-proposal-host" />

      <div v-if="bibleSummary || pendingDiffs.length > 0" class="demo-shadow-panel">
        <div class="demo-bible-line"><strong>影子设定库 (FictionBible)</strong>：{{ bibleSummary }}</div>
        <div v-for="diff in pendingDiffs" :key="diff.id" class="demo-diff-card" :data-diff-id="diff.id">
          <span>
            状态变更提案：<code>{{ diff.entityId }}.{{ diff.field }}</code>
            <code>{{ diff.before }}</code> → <code>{{ diff.after }}</code>（证据：“{{ diff.evidence }}”）
          </span>
          <div class="demo-diff-actions">
            <button type="button" class="demo-btn primary" @click="acceptDiff(diff.id)">确认写回设定库</button>
            <button type="button" class="demo-btn" @click="rejectDiff(diff.id)">忽略</button>
          </div>
        </div>
      </div>

      <div class="demo-grid">
        <div class="demo-card">
          <h4>Peer A — Anchored Markdown (<code>[b:shortId]</code>)</h4>
          <pre class="demo-md" data-testid="peer-a-md">{{ anchoredMarkdown }}</pre>
        </div>
        <div class="demo-card">
          <h4>Peer B — Synced Loro Replica</h4>
          <pre class="demo-md" data-testid="peer-b-md">{{ peerBMarkdown }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cadrat-demo {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  padding: 16px;
  margin-top: 16px;
  background: var(--vp-c-bg-soft);
}
.demo-toolbar,
.demo-controls,
.demo-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 10px;
}
.demo-sep {
  width: 1px;
  height: 18px;
  background: var(--vp-c-divider);
  margin: 0 2px;
}
.demo-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.85rem;
}
.demo-input {
  min-height: 28px;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  padding: 4px 8px;
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  width: 128px;
}
.demo-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 28px;
  min-height: 28px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  border-radius: 4px;
  padding: 4px 8px;
  font-size: 0.82rem;
  line-height: 1.25;
  cursor: pointer;
}
.demo-btn.primary {
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  color: #fff;
}
.demo-btn:disabled {
  opacity: 1;
  background: var(--vp-c-bg-soft);
  border-color: var(--vp-c-divider);
  color: var(--vp-c-text-2);
  cursor: not-allowed;
}
.demo-btn.active {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}
.demo-btn:focus-visible,
.demo-input:focus,
.demo-input:focus-visible {
  border-color: var(--vp-c-brand-1);
  outline: 2px solid var(--vp-c-brand-1);
  outline-offset: 2px;
}
.demo-pill {
  font-size: 0.74rem;
  padding: 2px 8px;
  border-radius: 999px;
  font-weight: 600;
}
.demo-pill.ok {
  background: #e6f6f4;
  color: #0f5f3c;
}
:global(html.dark) .demo-pill.ok {
  background: var(--vp-c-green-soft);
  color: var(--vp-c-green-3);
}
.demo-pill.warn {
  background: var(--vp-c-yellow-soft);
  color: var(--vp-c-yellow-1);
}
.demo-pill.info {
  background: var(--vp-c-indigo-soft);
  color: var(--vp-c-indigo-1);
}
.demo-editor-box {
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  padding: 12px 14px;
  margin-bottom: 10px;
}
.demo-editor-box :deep(.cadrat-surface) {
  --cadrat-text: var(--vp-c-text-1);
  --cadrat-muted: var(--vp-c-text-2);
  --cadrat-accent: var(--vp-c-brand-1);
  --cadrat-border: var(--vp-c-divider);
  --cadrat-code-bg: var(--vp-c-bg-soft);
}
.demo-proposal-host {
  margin-bottom: 10px;
}
.demo-shadow-panel {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  padding: 10px 12px;
  background: var(--vp-c-bg);
  margin-bottom: 12px;
  font-size: 0.82rem;
}
.demo-bible-line {
  margin-bottom: 6px;
}
.demo-diff-card {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  margin-top: 6px;
  border-radius: 4px;
  background: var(--vp-c-yellow-soft);
  border: 1px solid var(--vp-c-yellow-2);
  color: var(--vp-c-text-1);
}
.demo-diff-actions {
  display: flex;
  gap: 6px;
}
.demo-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 10px;
}
.demo-card {
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  padding: 10px 12px;
}
.demo-card h4 {
  margin: 0 0 6px;
  font-size: 0.84rem;
}
.demo-md {
  margin: 0;
  font-size: 0.78rem;
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.5;
}
.demo-loading {
  color: var(--vp-c-text-2);
  font-size: 0.9rem;
}
.demo-err {
  color: var(--vp-c-red-1);
}
</style>
