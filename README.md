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
│   ├── site/       # Unified public VitePress v2 site: docs (/guide/*), React Playground (/playground), and WC demo (/demo/) (Cloudflare Workers Static Assets)
│   └── spike/      # Stage 0 technical probe harness (local/CI only)
└── packages/
    ├── core/        # Runtime-agnostic kernel: 14 built-in blocks, 11 marks, sanitizers, table utils, plugins & Anchored MD
    ├── crdt-loro/   # Loro CRDT adapter, Frontier time-travel & EphemeralStore presence
    ├── sync/        # BroadcastChannel, WebSocket & MemorySyncHub multiplayer sync
    ├── ai/          # Isolated Proposal store, BYOK streaming providers, context & Agent tools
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

# Full Stage 4 verification (purity check, typecheck, unit tests, builds)
pnpm verify

# 5-peer, 10,000-op CRDT chaos convergence test
pnpm test:chaos

# Build all 9 publishable v1.0.0 packages (dist/ ESM + .d.ts) and verify via pnpm pack
pnpm build:packages
pnpm verify:packages

# Full release gate (verify + chaos + build/verify packages + Cloudflare dry-runs)
pnpm verify:release

# Run 3-engine Playwright E2E & SLA benchmark tests (spike + unified site/playground)
pnpm test:e2e

# Local dev servers
pnpm dev:spike
pnpm dev:site
```

All 10 packages under `packages/` are versioned at `1.0.0` with `publishConfig` pointing at compiled `dist/` ESM + `.d.ts` artifacts while keeping workspace `exports` pointed at `./src` for zero-prebuild local dev and Cloudflare Workers Builds. See [CHANGELOG.md](./CHANGELOG.md) for release notes.

## Deploy to Cloudflare Workers

Cadrat keeps a **single** public static site deployment: `apps/site` (`cadrat`) serves the docs (`/`, `/guide/*`), the full React Playground (`/playground`), and the `<cadrat-editor>` Web Component demo (`/demo/`) via **Cloudflare Workers Static Assets** (`apps/site/wrangler.jsonc`). `apps/spike` is a local/CI probe harness and is not deployed.

If Cadrat later requires server-side features (such as a WebSocket sync relay / Durable Objects, hosted AI proxy, or auth), deploy them as a **separate dedicated server Worker** (e.g. `apps/server` / `cadrat-server`) rather than splitting the frontend sites or migrating the static site to an SSR framework.

- **Cloudflare Workers Builds (GitHub auto-deploy)** — one Worker connected to this repository:

  | Worker | Root directory | Build command | Deploy command | Build watch paths (Include) |
  | --- | --- | --- | --- | --- |
  | `cadrat` | `apps/site` | `pnpm build` | `pnpm exec wrangler deploy` | `apps/site/*`, `packages/*`, `package.json`, `pnpm-lock.yaml` |

  (Alternatively, keep Root directory as `/` and use `pnpm build:site` / `pnpm --filter @cadrat/site exec wrangler deploy`.)

- **Local CLI**:

```bash
pnpm deploy:site:dry-run
pnpm deploy:site
```

## License

MIT © Liting
