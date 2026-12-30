# Changelog

All notable changes to **Cadrat** are documented in this file.

## v1.1.0 — 2026-12-31

### Stage 7 — Multi-Chapter Workspace, OPFS Storage & External Markdown Reconciliation
- Added `reconcileExternalMarkdown()` in `@cadrat/storage` with common prefix/suffix alignment (preserving untouched `BlockId`s and CRDT history), in-place middle updates, and 1-step atomic Undo.
- Added `OpfsPersistenceAdapter`, `supportsOpfs()`, `createBrowserPersistenceAdapter()` (OPFS with IndexedDB fallback), and `MultiDocStorageManager` sharing a canonical domain shadow state across chapters.
- Added Chapter 37 ↔ Chapter 38 workspace switching and external `.md` drift reconciliation UI in `apps/workbench`, verified via 3-engine `workspace-and-reconcile.spec.ts`.
- Added public guide `apps/site/guide/sync-and-time-travel.md` and updated docs across Stages 5–7.

### Stage 6 — BYOK Streaming AI Providers & Slash/Selection Command Bar
- Added `parseSseLines()`, `createOpenAICompatibleProvider()`, `createAnthropicProvider()`, `createLocalDemoProvider()`, and `streamProposalFromProvider()` in `@cadrat/ai` (plus `updateBlockPatchBlocks()` on `CadratProposalStore`).
- Verified split multi-byte UTF-8 SSE frame parsing, HTTP error surfacing, mid-stream rebase/conflict detection, and zero-pollution `AbortController` cancellation.
- Added floating Slash Menu (`/`), Selection Action Bar (`AI 润色` / `AI 精简` / `B` / `I` / `</>`), **停止生成** abort control, and in-memory-only BYOK drawer in `apps/workbench`, verified via 3-engine `ai-commands.spec.ts`.

### Stage 5 — Real-Time Multiplayer Sync & Frontier Time-Travel
- Added `CheckpointRecord`, `BlockDiffEntry`, and optional Frontier time-travel hooks on `CadratStore` (`getBlocksAtFrontier`, `diffFromFrontier`, `restoreFrontier`, `subscribeLocalUpdates`), implemented in `LoroCadratStore` via `forkAt()` and `revertTo() + commit()`.
- Added `@cadrat/sync` (10th workspace package, zero DOM/UI/btoa/Buffer) with `MemorySyncHub`, `BroadcastChannelSyncTransport`, `WebSocketSyncTransport` (offline queue + exponential backoff), and `CadratSyncSession` (hello/snapshot catch-up + bidirectional reconnect anti-entropy).
- Wired multi-tab `BroadcastChannel` sync, presence highlighting, and Frontier checkpoint diff/restore UI into `apps/workbench`, verified via 3-engine `sync-and-history.spec.ts`.

## v1.0.0 — 2026-12-31

### Stage 4 — Release Hardening, SLA Gate & Publishable Packages
- **Diagnostic Quick-Fixes & Full Fiction Continuity Rules**:
  - Added `DiagnosticQuickFix` to `@cadrat/core`, forwarded via `emit_diagnostic` in `@cadrat/ai`.
  - Added `quickFix` suggestions across injury contradictions, knowledge leaks, and anti-slop clichés, plus `fiction/item-owner-contradiction` and foreshadowing resolution `StateDiffProposal` extraction in `@cadrat/state`.
  - Wired one-click **一键修复** inline patch proposals and pending foreshadowing display in `apps/workbench`.
- **1,500-Block Hot-Path Optimizations** (110,941 chars, 23 mounted DOM rows, 0 highlight mutations):
  - Incremental block snapshot cache with early internal invalidation in `LoroCadratStore`.
  - Lazy `anchoredMarkdown` getter and `useCallback`-stabilized listeners in `useCadratEditor`.
  - 60 ms async Worker debounce (> 200 blocks) and diagnostic deduplication in `ShadowStateBus`.
  - Batched post-write virtual row height measurements in `CadratDomView`.
  - Measured Input-to-Paint P95 improved from `123.4 / 331 / 275 ms` to **`16.8 / 17 / 17 ms`** (Chromium / Firefox / WebKit); Shadow Worker diagnostic latency **`2–5.9 ms`**.
- **Quantitative SLA & Chaos Verification**:
  - Added 5-peer, 10,000-op unreliable-network CRDT chaos test (`pnpm test:chaos`, **3.19 s**, 100% convergence, zero lone UTF-16 surrogates).
  - Added Anchored Markdown vs. styled HTML compression benchmark (**`83.9%` reduction** over 20 styled blocks).
  - Added 3-engine Playwright SLA benchmark (`apps/workbench/tests/e2e/sla-benchmark.spec.ts`).
- **Publishable `v1.0.0` Packages**:
  - Converted all 62 internal relative imports across 28 files in `packages/*/src` to explicit `.js` specifiers.
  - Added `publishConfig` (`dist/` ESM + `.d.ts` + CSS), `license`, `files`, `repository`, and `sideEffects` across all 9 packages while keeping workspace `exports` pointed at `./src` for zero-prebuild dev and Cloudflare Workers Builds.
  - Added `scripts/build-packages.mjs`, `scripts/verify-packages.mjs` (`pnpm pack` + Node ESM runtime smoke + strict `NodeNext` TypeScript consumer check), and root `verify:release`.
- **Public Docs & CI**:
  - Added VitePress v2 guides for AI & Shadow State, Plugins & Storage, and Packages & Benchmarks.
  - Added `.github/workflows/ci.yml` (`verify-and-pack` and 3-engine `e2e` jobs).

### Stage 3 — Production Workbench & Local-First Storage
- Added `CadratSchemaRegistry` (`calloutPlugin`, `sceneBeatPlugin`), custom block renderers with per-block error boundaries, `@cadrat/storage` dual-track `.md` + `.cadrat/` sidecar and IndexedDB auto-save, `VirtualWindowCalculator`, `EditContext` adapter, and `apps/workbench`.
- Configured Cloudflare Workers Static Assets deployment for both `apps/site` (`cadrat`) and `apps/workbench` (`cadrat-workbench`).

### Stage 2 — AI Reviewable Canvas & Ecosystem
- Added `@cadrat/ai` (`CadratProposalStore`, `extractAgentContext`, `executeAgentTool`), `@cadrat/state` (`ShadowStateBus`, `WorkerTransport`, `createFictionContinuityProjector`), `@cadrat/io-markdown` (pure-TS HTML sanitizer & GFM I/O), `LoroPresenceStore`, `<cadrat-editor>` Web Component, and `@cadrat/react`.

### Stage 1 — Kernel MVP
- Added `@cadrat/core`, `@cadrat/crdt-loro`, `@cadrat/dom` (`plaintext-only` + `beforeinput`, IME composition sandbox, hybrid cross-block selection, `CSS.highlights`, `moveBefore()` fallback), `scripts/check-purity.mjs`, and VitePress v2 site.

### Stage 0 — Technical Spike (Gate 0 GO)
- Validated hybrid cross-block selection, CJK IME + concurrent Loro sync, 1,000-block `CSS.highlights` zero-DOM stress test, and AI proposal rebase/conflict semantics across Chromium, Firefox, and WebKit.
