# Packages & Measured Benchmarks (`v1.0.0`)

## Package Matrix

All ten workspace packages are versioned at `1.0.0`, emit ESM JavaScript + TypeScript declarations (`dist/index.js`, `dist/index.d.ts`) on `build:packages`, and are verified via `pnpm pack` with both a real Node ESM runtime smoke test and a strict `NodeNext` TypeScript consumer check.

| Package | Runtime Role | Boundary |
| :--- | :--- | :--- |
| `@cadrat/core` | Kernel protocol, plugins, grapheme navigation, Anchored Markdown | Zero runtime deps, zero DOM |
| `@cadrat/crdt-loro` | `LoroCadratStore` (with incremental block cache & Frontier time-travel) & `LoroPresenceStore` | Zero DOM / UI framework |
| `@cadrat/sync` | `CadratSyncSession`, `BroadcastChannel`, `WebSocket` (offline queue + backoff) & `MemorySyncHub` | Zero DOM / UI / `btoa` / `Buffer` |
| `@cadrat/ai` | `CadratProposalStore`, context extraction & 4 Agent tools | Zero DOM / Loro / UI |
| `@cadrat/state` | `ShadowStateBus`, Worker protocol & fiction continuity projector | Zero DOM / Loro / UI |
| `@cadrat/io-markdown` | Pure-TS sanitized HTML parser, GFM Markdown I/O & atomic paste | Zero DOM / `DOMParser` / UI |
| `@cadrat/storage` | Dual-track `.md` + `.cadrat/` sidecar, OPFS/IndexedDB, `reconcileExternalMarkdown` & `MultiDocStorageManager` | Zero Loro / UI / `btoa` / `Buffer` |
| `@cadrat/dom` | `plaintext-only` view, `CSS.highlights`, virtual window, `EditContext` | Zero React / Vue |
| `@cadrat/wc` | Light DOM `<cadrat-editor>` custom element (`connectedMoveCallback`) | Zero React / Vue |
| `@cadrat/react` | `useCadratEditor` (lazy `anchoredMarkdown`) & `CadratEditorView` | Peer: `react >= 18` |

## Browser Baseline

Measured in Playwright `1.66.0` (macOS arm64, Stage 0 Spike):

| Engine | `CSS.highlights` | `plaintext-only` | `content-visibility` | `moveBefore()` |
| :--- | :---: | :---: | :---: | :---: |
| **Chromium 160** | `true` | `true` | `true` | `true` |
| **Firefox 162** | `true` | `true` | `true` | `true` |
| **WebKit / Safari 27.2** | `true` | `true` | `true` | `false` (`insertBefore` fallback) |

> `loro_wasm_bg.wasm` measures `2,542.37 kB` raw / `1,073.48 kB` gzip. Always lazy-load editor bundles (e.g. `<ClientOnly>` + dynamic `import()`) and alias `loro-crdt` → `loro-crdt/bundler` with `vite-plugin-wasm` on Vite 8 so production builds never fall back to synchronous XHR.

## Measured Stage 4 SLA Benchmarks

Environment: macOS arm64 · Node `v26.15.1` · pnpm `12.31.0` · Vite `8.4.6` · Vitest `5.1.2` · Playwright `1.66.0`.

### Dual-Representation Compression

| Suite | Anchored Markdown | Equivalent Styled HTML | Reduction |
| :--- | :---: | :---: | :---: |
| `@cadrat/core` (20 styled blocks) | `1,011 chars` | `6,281 chars` | **`83.9%`** (target ≥ 50%) |
| Stage 0 Probe 4 | `192 chars` | `2,635 chars` | **`92.7%`** (`84.5%` token est.) |

### CRDT Chaos Convergence (`pnpm test:chaos`)

- **5 peers · 10,000 randomized operations** (create/insert/delete/grapheme-aligned ZWJ emoji/marks/type changes/move/undo/redo) with out-of-order, duplicated, and delayed packet delivery via `subscribeLocalUpdates()`.
- Result: **100% convergence** across all 5 peers on Anchored Markdown, ordered block IDs, types, attrs, runs, and zero lone UTF-16 surrogates.
- Metrics: `finalBlocks: 378`, `undoCount: 491`, `redoCount: 17`, `capturedLocalPackets: 8,884`, `deliveredPackets: 3,247`, `duplicatePackets: 541`, `delayedFlushed: 47`.
- Runtime optimization: `78.69 s` (naive full-history `exportUpdate()`) → `6.26 s` (`subscribeLocalUpdates()`) → **`3.19 s`** (with `LoroCadratStore` incremental snapshot caching).

### Virtualized 1,500-Block / 110,941-Char Playground SLA (`sla-benchmark.spec.ts`)

| Engine | Shadow Worker Latency (≤ 300 ms) | Mounted DOM Rows (≤ 80) | Highlight DOM Mutations | Input-to-Paint P50 / P95 / P99 (After Optimization) | Before Optimization (P50 / P95 / P99) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Chromium 160** | **`5.9 ms`** | **`23`** | **`0`** | **`16.7 / 16.8 / 17.3 ms`** | `112.4 / 123.4 / 125.9 ms` |
| **Firefox 162** | **`2 ms`** | **`23`** | **`0`** | **`17 / 17 / 17 ms`** | `177 / 331 / 360 ms` |
| **WebKit / Safari 27.2** | **`4 ms`** | **`23`** | **`0`** | **`17 / 17 / 24 ms`** | `117 / 275 / 361 ms` |

Key optimizations that drove P95 down **7×–19×** into a single 60 Hz frame budget:

1. Incremental block snapshot cache in `LoroCadratStore` with early internal invalidation before external subscribers.
2. Lazy `anchoredMarkdown` getter and memoized `useCallback` hooks in `useCadratEditor`.
3. Large-document (> 200 blocks) 60 ms debounce and no-op diagnostic deduplication in `ShadowStateBus`.
4. Batched post-write height measurement in `CadratDomView.reconcile()`.
