import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const PACKAGES = [
  'core',
  'crdt-loro',
  'sync',
  'ai',
  'state',
  'io-markdown',
  'storage',
  'dom',
  'wc',
  'react',
];

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cadrat-pack-verify-'));
const tmpTarballs = path.join(tmpRoot, 'tarballs');
const tmpConsumer = path.join(tmpRoot, 'consumer');
const consumerModules = path.join(tmpConsumer, 'node_modules');
const consumerScope = path.join(consumerModules, '@cadrat');

fs.mkdirSync(tmpTarballs, { recursive: true });
fs.mkdirSync(consumerScope, { recursive: true });

try {
  // 1. Pack all 9 packages into temporary tarball directory
  for (const pkg of PACKAGES) {
    const pkgDir = path.join(ROOT, 'packages', pkg);
    execFileSync('pnpm', ['pack', '--pack-destination', tmpTarballs], {
      cwd: pkgDir,
      stdio: 'pipe',
    });
  }

  const tarballs = fs.readdirSync(tmpTarballs).filter((f) => f.endsWith('.tgz'));
  assert.equal(tarballs.length, PACKAGES.length, `Expected ${PACKAGES.length} tarballs, found ${tarballs.length}`);

  // 2. Extract and validate packed package.json metadata
  for (const pkg of PACKAGES) {
    const expectedPrefix = `cadrat-${pkg}-`;
    const tarballName = tarballs.find((f) => f.startsWith(expectedPrefix));
    assert.ok(tarballName, `Missing tarball for @cadrat/${pkg} (files: ${tarballs.join(', ')})`);

    const extractDir = path.join(consumerScope, pkg);
    fs.mkdirSync(extractDir, { recursive: true });
    execFileSync('tar', ['-xzf', path.join(tmpTarballs, tarballName), '--strip-components=1', '-C', extractDir]);

    const packedPkg = JSON.parse(fs.readFileSync(path.join(extractDir, 'package.json'), 'utf8'));
    assert.equal(packedPkg.name, `@cadrat/${pkg}`);
    assert.equal(packedPkg.version, '1.0.0', `@cadrat/${pkg}: expected version 1.0.0`);
    assert.equal(packedPkg.exports?.['.']?.import, './dist/index.js', `@cadrat/${pkg}: expected exports['.'].import`);
    assert.equal(packedPkg.exports?.['.']?.types, './dist/index.d.ts', `@cadrat/${pkg}: expected exports['.'].types`);
    if (pkg === 'dom') {
      assert.equal(packedPkg.exports?.['./styles.css'], './dist/styles.css', '@cadrat/dom: expected styles.css export');
      assert.ok(fs.existsSync(path.join(extractDir, 'dist', 'styles.css')), '@cadrat/dom: missing dist/styles.css');
    }

    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      const deps = packedPkg[section] ?? {};
      for (const [dep, ver] of Object.entries(deps)) {
        assert.ok(
          !String(ver).includes('workspace:'),
          `@cadrat/${pkg}: unresolved workspace specifier in ${section}.${dep}: ${ver}`,
        );
      }
    }
  }

  // 3. Symlink external runtime deps from workspace node_modules
  const externalLinks = [
    ['loro-crdt', fs.realpathSync(path.join(ROOT, 'packages/crdt-loro/node_modules/loro-crdt'))],
    ['react', fs.realpathSync(path.join(ROOT, 'packages/react/node_modules/react'))],
    ['@types/react', fs.realpathSync(path.join(ROOT, 'packages/react/node_modules/@types/react'))],
  ];
  for (const [name, target] of externalLinks) {
    const dest = path.join(consumerModules, name);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.symlinkSync(target, dest, 'dir');
  }

  // 4. Write minimal consumer package.json (ESM)
  fs.writeFileSync(
    path.join(tmpConsumer, 'package.json'),
    JSON.stringify({ name: 'cadrat-consumer-smoke', private: true, type: 'module' }, null, 2) + '\n',
  );

  // 5. Real Node ESM runtime smoke test across all 6 non-DOM packages
  const smokeScript = `
import assert from 'node:assert/strict';
import { CadratEditor, calloutPlugin, sceneBeatPlugin } from '@cadrat/core';
import { LoroCadratStore } from '@cadrat/crdt-loro';
import { CadratSyncSession, MemorySyncHub } from '@cadrat/sync';
import { CadratProposalStore, extractAgentContext, executeAgentTool } from '@cadrat/ai';
import { ShadowStateBus, createFictionContinuityProjector } from '@cadrat/state';
import { parseClipboardHtml, serializeBlocksToMarkdown } from '@cadrat/io-markdown';
import { exportDualTrack, importDualTrack } from '@cadrat/storage';

const store = new LoroCadratStore({ peerId: 42n });
const editor = new CadratEditor(store, { plugins: [calloutPlugin, sceneBeatPlugin] });
const b1 = store.createBlock('林渊跃起挥剑，脱口说出顾沉舟的密令。');
const ctx = extractAgentContext(store, { targetBlockId: b1 });
assert.ok(ctx.anchoredMarkdown.includes('林渊'));

const proposals = new CadratProposalStore(store);
const res = executeAgentTool(store, proposals, {
  tool: 'propose_range_edit',
  targetBlockId: b1,
  startOffset: 2,
  endOffset: 6,
  proposedText: '侧身格挡',
  reason: '符合伤势',
  provenance: { source: 'smoke', promptSummary: 'verify' },
});
assert.equal(res.kind, 'proposal');
assert.equal(proposals.accept(res.proposal.id).status, 'accepted');
assert.ok(store.getText(b1).includes('侧身格挡'));

const bus = new ShadowStateBus(createFictionContinuityProjector());
bus.bindToEditor(editor);
assert.ok(editor.getDiagnostics().some((d) => d.ruleId === 'fiction/knowledge-leak'));

const parsed = parseClipboardHtml('<p><b>Hello</b> world</p>');
assert.equal(parsed.length, 1);
const storeMd = new LoroCadratStore({ peerId: 7n });
const mdId = storeMd.createBlock('Hello world');
storeMd.setMark(mdId, 0, 5, 'bold', true);
assert.ok(serializeBlocksToMarkdown(storeMd.getBlocks()).includes('**Hello**'));

const bundle = exportDualTrack(store, { docId: 'smoke-doc', shadowState: bus.getSnapshot().state });
const store2 = new LoroCadratStore({ peerId: 99n });
const imported = importDualTrack(store2, bundle);
assert.equal(store2.getText(b1), store.getText(b1));
assert.equal(imported.source, 'sidecar');
assert.ok(imported.shadowState);
assert.equal(bundle.sidecar.docId, 'smoke-doc');

const hub = new MemorySyncHub();
const sA = new LoroCadratStore({ peerId: 101n });
const sB = new LoroCadratStore({ peerId: 102n });
const syncA = new CadratSyncSession({ store: sA, transport: hub.createTransport('r', 'a'), roomId: 'r', peerId: 'a' });
const syncB = new CadratSyncSession({ store: sB, transport: hub.createTransport('r', 'b'), roomId: 'r', peerId: 'b' });
syncA.start();
syncB.start();
const sb = sA.createBlock('Synced hello');
assert.equal(sB.getText(sb), 'Synced hello');
syncA.destroy();
syncB.destroy();
console.log('Node ESM smoke test PASSED for 7 runtime packages.');
`;
  const smokePath = path.join(tmpConsumer, 'smoke.mjs');
  fs.writeFileSync(smokePath, smokeScript, 'utf8');
  execFileSync('node', [smokePath], { cwd: tmpConsumer, stdio: 'inherit' });

  // 6. Strict NodeNext TypeScript consumer check across ALL 9 packed packages
  const consumerTs = `
import { CadratEditor, type Diagnostic, type DiagnosticQuickFix } from '@cadrat/core';
import { LoroCadratStore, LoroPresenceStore } from '@cadrat/crdt-loro';
import { CadratSyncSession, MemorySyncHub, BroadcastChannelSyncTransport, WebSocketSyncTransport } from '@cadrat/sync';
import { CadratProposalStore, extractAgentContext, executeAgentTool } from '@cadrat/ai';
import { ShadowStateBus, createFictionContinuityProjector, type FictionBible } from '@cadrat/state';
import { parseClipboardHtml, serializeBlocksToMarkdown, insertParsedBlocks } from '@cadrat/io-markdown';
import { exportDualTrack, importDualTrack, IndexedDbPersistenceAdapter } from '@cadrat/storage';
import { CadratDomView, HighlightLayerManager, VirtualWindowCalculator } from '@cadrat/dom';
import { CadratEditorElement, defineCadratElement } from '@cadrat/wc';
import { CadratEditorView, useCadratEditor } from '@cadrat/react';

export const checkRefs = [
  CadratEditor,
  LoroCadratStore,
  LoroPresenceStore,
  CadratSyncSession,
  MemorySyncHub,
  BroadcastChannelSyncTransport,
  WebSocketSyncTransport,
  CadratProposalStore,
  extractAgentContext,
  executeAgentTool,
  ShadowStateBus,
  createFictionContinuityProjector,
  parseClipboardHtml,
  serializeBlocksToMarkdown,
  insertParsedBlocks,
  exportDualTrack,
  importDualTrack,
  IndexedDbPersistenceAdapter,
  CadratDomView,
  HighlightLayerManager,
  VirtualWindowCalculator,
  CadratEditorElement,
  defineCadratElement,
  CadratEditorView,
  useCadratEditor,
];
export type CheckTypes = [Diagnostic, DiagnosticQuickFix, FictionBible];
`;
  const consumerTsPath = path.join(tmpConsumer, 'consumer.ts');
  fs.writeFileSync(consumerTsPath, consumerTs, 'utf8');
  execFileSync(
    path.join(ROOT, 'node_modules', '.bin', 'tsc'),
    [
      '--noEmit',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--target',
      'ES2023',
      '--lib',
      'ES2023,DOM,DOM.Iterable',
      '--strict',
      '--skipLibCheck',
      '--jsx',
      'react-jsx',
      consumerTsPath,
    ],
    { cwd: tmpConsumer, stdio: 'inherit' },
  );

  console.log('Strict NodeNext TypeScript consumer check PASSED for all 10 packed packages.');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
