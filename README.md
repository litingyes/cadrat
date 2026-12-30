# Cadrat

> Named after the metal spacing quad used in movable type, **Cadrat** is a framework-agnostic, CRDT-native block editor kernel built on modern Web standards for human-in-the-loop AI editing.

## Architecture Overview

Cadrat decouples document state, semantic reasoning, AI proposals, and DOM rendering into four layers:

1. **Layer 1 — CRDT Document Kernel** (`Loro`): Movable block tree, Peritext-style rich text, stable cursor anchors, frontier-based time travel, and local-first persistence.
2. **Layer 2 — Shadow State & Domain Linter Bus**: Incremental Worker-side projection connecting document prose to external structured state and emitting anchored diagnostics.
3. **Layer 3 — AI Native Protocol & Proposal Layer**: Dual representation (`Doc ↔ Anchored Markdown`), isolated streaming proposals, optimistic rebase, conflict detection, and atomic accept/reject.
4. **Layer 4 — Native Web View & Zero-DOM Overlay**: Per-block `contenteditable="plaintext-only"` + `beforeinput`, hybrid cross-block selection, IME composition sandbox, `CSS Custom Highlight API` decoration registry, and `content-visibility: auto` deferral.

## Browser Baseline

Targets modern evergreen browsers supporting:

- `contenteditable="plaintext-only"` (Baseline 2025-03)
- `content-visibility: auto` (Baseline 2025-09)
- `CSS Custom Highlight API` (Baseline 2026-03: Chrome 105+, Edge 105+, Safari 17.2+, Firefox 149+)

Progressive enhancements include `Element.prototype.moveBefore()` (with `insertBefore` fallback) and future Chromium `EditContext API` input adapters.

## Workspace Layout

```text
cadrat/
├── apps/
│   ├── site/       # Public VitePress v2 docs & interactive demo (Cloudflare Workers Static Assets)
│   ├── spike/      # Stage 0 technical probe harness (local/CI only)
│   └── workbench/  # Stage 3 long-form fiction reference workbench (React 19 + Web Worker + IndexedDB)
└── packages/
    ├── core/        # Runtime-agnostic kernel, CadratStore protocol, plugins, grapheme & Anchored MD
    ├── crdt-loro/   # Loro CRDT adapter & EphemeralStore presence
    ├── ai/          # Isolated Proposal store, context extraction & Agent tool execution
    ├── state/       # ShadowStateBus, Worker protocol & FictionBible continuity projector
    ├── io-markdown/ # Sanitized clipboard HTML tokenizer, GFM Markdown I/O & atomic paste
    ├── storage/     # Dual-track .md + .cadrat/ sidecar & IndexedDB persistence
    ├── dom/         # plaintext-only view, Highlight API manager, virtual windowing & EditContext adapter
    ├── wc/          # Light DOM <cadrat-editor> Web Component
    └── react/       # Thin React 18/19 hooks & view wrapper
```

## Development

```bash
pnpm install

# Stage 0 technical spike
pnpm dev:spike
pnpm build:spike
pnpm test:spike:unit
pnpm test:spike:e2e

# Public docs & interactive demo site
pnpm dev:site
pnpm build:site

# Typecheck all workspace packages
pnpm typecheck
```

## Deploy to Cloudflare Workers

Only `apps/site` needs to be deployed (using **Cloudflare Workers Static Assets** via `apps/site/wrangler.jsonc`; `apps/spike` is a local/CI probe harness).

- **Cloudflare Workers Builds (GitHub auto-deploy)**:
  - Option 1 — Root directory: `apps/site`, Build command: `pnpm build`, Deploy command: `pnpm exec wrangler deploy`
  - Option 2 — Root directory: `/` (repo root), Build command: `pnpm build:site`, Deploy command: `pnpm --filter @cadrat/site exec wrangler deploy`
- **Local CLI**:

```bash
pnpm deploy:site:dry-run
pnpm deploy:site
```

## License

MIT © Liting
