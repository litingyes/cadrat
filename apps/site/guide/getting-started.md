# Getting Started

**Cadrat** (named after the metal spacing quad in movable type) is an in-development, framework-agnostic block editor kernel designed for human-in-the-loop AI editing and real-time collaboration.

> **Project status**: Cadrat has passed **Gate 0** and **Stage 1 (`v0.1`)**, and is completing **Stage 2 (`v0.5`)** across Chromium, Firefox, and WebKit.

## Packages

- `@cadrat/core`: Runtime-agnostic block editor kernel (zero DOM, zero framework, zero CRDT vendor deps) with `CadratStore` protocol, `Intl.Segmenter` grapheme navigation, Markdown shortcuts, and Anchored Markdown serialization/patching.
- `@cadrat/crdt-loro`: Loro CRDT (`loro-crdt`) adapter featuring Movable Tree blocks, Peritext-style inline marks, stable base64 cursor anchors, `UndoManager`, and `EphemeralStore` presence (`LoroPresenceStore`).
- `@cadrat/ai`: Isolated streaming Proposal store (`inline_ghost`, `inline_patch`, `block_patch`), optimistic rebase & conflict detection, heading-breadcrumb context extraction, and Agent tool execution.
- `@cadrat/state`: Runtime-agnostic `ShadowStateBus`, Worker transport protocol, and fiction continuity projector (`FictionBible` reverse diagnostics + forward `StateDiffProposal` extraction).
- `@cadrat/io-markdown`: Pure-TS sanitized HTML clipboard parser (zero `DOMParser`/`innerHTML`), GFM Markdown bidirectional I/O, and atomic multi-block paste.
- `@cadrat/dom`: Native Web standards view (`contenteditable="plaintext-only"` + `beforeinput`, IME composition sandbox, hybrid cross-block selection, `CSS Custom Highlight API` manager, `moveBefore()` progressive enhancement, remote presence, proposal review cards, headless slash/selection hooks).
- `@cadrat/wc` & `@cadrat/react`: Thin `<cadrat-editor>` Light DOM custom element (with `connectedMoveCallback`) and React 18/19 adapter (`useCadratEditor`, `CadratEditorView`).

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

# Run 3-engine Playwright E2E tests (spike + live VitePress demo)
pnpm test:e2e

# Run the Stage 0 technical probe harness
pnpm dev:spike

# Run this documentation & demo site locally
pnpm dev:site
```

## Deploy to Cloudflare Workers

This site deploys as a pure static **Cloudflare Worker with Static Assets** via `apps/site/wrangler.jsonc` (`compatibility_date: "2026-12-31"`, observability logs and traces enabled).

- **Workers Builds (GitHub auto-deploy)**: set Root directory to `apps/site`, Build command to `pnpm build`, and Deploy command to `pnpm exec wrangler deploy` (or from repo root: Build `pnpm build:site`, Deploy `pnpm --filter @cadrat/site exec wrangler deploy`).
- **Local CLI**:

```bash
pnpm deploy:site:dry-run
pnpm deploy:site
```

## Site Architecture Note

This documentation and interactive demo site is built with **VitePress** as a pure static site. If Cadrat later introduces server-side API features (such as hosted AI proxy endpoints, auth, or collaborative room directories), the site can migrate cleanly to **TanStack Start + React**.
