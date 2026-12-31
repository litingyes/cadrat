# Getting Started

**Cadrat** (named after the metal spacing quad in movable type) is an in-development, framework-agnostic block editor kernel designed for human-in-the-loop AI editing and real-time collaboration.

> **Project status**: Cadrat has completed **Gate 0**, **Stage 1 (`v0.1`)**, **Stage 2 (`v0.5`)**, **Stage 3 (`v1.0`)**, and **Stages 4–7 (`v1.1`)**, verified across Chromium, Firefox, and WebKit.

## Packages

- `@cadrat/core`: Runtime-agnostic block editor kernel (zero DOM, zero framework, zero CRDT vendor deps) with `CadratStore` protocol, 14 built-in block types, 11 inline marks, nesting/alignment/hard-break commands, URL/color sanitizers, GFM table utilities, plugin schema registry (`calloutPlugin`, `sceneBeatPlugin`), `Intl.Segmenter` grapheme navigation, block & inline Markdown shortcuts, and Anchored Markdown serialization/patching.
- `@cadrat/crdt-loro`: Loro CRDT (`loro-crdt`) adapter featuring Movable Tree blocks (including custom plugin block types), Peritext-style inline marks, stable base64 cursor anchors, `UndoManager`, and `EphemeralStore` presence (`LoroPresenceStore`).
- `@cadrat/ai`: Isolated streaming Proposal store (`inline_ghost`, `inline_patch`, `block_patch`), optimistic rebase & conflict detection, heading-breadcrumb context extraction, and Agent tool execution.
- `@cadrat/state`: Runtime-agnostic `ShadowStateBus`, Worker transport protocol, and fiction continuity projector (`FictionBible` reverse diagnostics + forward `StateDiffProposal` extraction).
- `@cadrat/io-markdown`: Pure-TS sanitized HTML clipboard parser (zero `DOMParser`/`innerHTML`), GFM Markdown bidirectional I/O, and atomic multi-block paste.
- `@cadrat/storage`: Dual-track `.md` + `.cadrat/` sidecar serialization, external Markdown drift detection, and Local-First IndexedDB persistence (`attachAutoSave`).
- `@cadrat/dom`: Native Web standards view (`contenteditable="plaintext-only"` + `beforeinput`, IME composition sandbox, hybrid cross-block selection, `CSS Custom Highlight API` manager, `moveBefore()` progressive enhancement, virtual windowing for 50k+ char docs, experimental `EditContext` adapter, per-block plugin error boundaries).
- `@cadrat/wc` & `@cadrat/react`: Thin `<cadrat-editor>` Light DOM custom element (with `connectedMoveCallback`) and React 18/19 adapter (`useCadratEditor`, `CadratEditorView`).
- `apps/site` (`/playground`): Unified docs and full interactive React Playground combining a real Web Worker `ShadowStateBus`, entity hover inspector, `scene-beat` AI expansion, IndexedDB persistence, multi-tab sync, Frontier time-travel, and 1,500-block virtual scrolling (alongside the compact `<cadrat-editor>` Web Component demo at `/demo/`).

## Browser Baseline

Cadrat targets modern evergreen browsers that natively support:

- `contenteditable="plaintext-only"` (Baseline 2025-03)
- `content-visibility: auto` (Baseline 2025-09)
- `CSS Custom Highlight API` (Baseline 2026-03: Chrome 105+, Edge 105+, Safari 17.2+, Firefox 149+)

Progressive enhancements such as `Element.prototype.moveBefore()` and the Chromium `EditContext API` are layered on top via feature detection with clean fallbacks.

## Local Development

```bash
pnpm install

# Full Stage 1 verification (purity check, typecheck, unit tests, builds)
pnpm verify

# Run 3-engine Playwright E2E tests (spike + unified docs & Playground site)
pnpm test:e2e

# Run the Stage 0 technical probe harness
pnpm dev:spike

# Run this documentation & demo site locally
pnpm dev:site
```

## Deploy to Cloudflare Workers

This site deploys as a single pure static **Cloudflare Worker with Static Assets** (`cadrat`) via `apps/site/wrangler.jsonc` (`compatibility_date: "2026-12-31"`, observability logs and traces enabled), serving both Docs and the interactive Playground (`/playground`).

- **Workers Builds (GitHub auto-deploy)**: set Root directory to `apps/site`, Build command to `pnpm build`, and Deploy command to `pnpm exec wrangler deploy` (or from repo root: Build `pnpm build:site`, Deploy `pnpm --filter @cadrat/site exec wrangler deploy`).
- **Local CLI**:

```bash
pnpm deploy:site:dry-run
pnpm deploy:site
```

## Site Architecture Note

This documentation site and interactive Playground live together in **VitePress** as a single pure static site deployed on one Cloudflare Worker (`cadrat`). If Cadrat later needs server-side capabilities (such as a WebSocket multiplayer relay, hosted AI proxy endpoints, auth, or collaborative room persistence), deploy them as a **separate dedicated server Worker** rather than splitting the public site or migrating VitePress to an SSR framework.
