# Plugins, Storage & Virtual Windowing

## Built-in Blocks & Inline Marks (`@cadrat/core`)

Cadrat ships **14 built-in block types** and **11 Peritext-style inline marks** with Tiptap-parity Markdown shortcuts, tree nesting, text alignment, and hard breaks:

- **Blocks**: `paragraph`, `heading` (H1–H6), `bullet`, `ordered` (with custom `start`), `task` (checkbox), `quote`, `code` (multiline + language header), `divider` (`---` / `***` / `___`), `image` (`figure` + caption + safe URL validation), `table` (editable GFM table with sticky header, row/column ops, column alignment), `details` (collapsible container with child blocks), `callout` (`info` | `warning` | `tip` | `danger` | `note`), `math` (`$$` TeX block), and `embed` (`video` / `audio` / allowlisted YouTube & Vimeo `iframe` / safe `bookmark` fallback).
- **Inline marks**: `bold`, `italic`, `strike`, `underline`, `code`, `highlight` (boolean or sanitized CSS color), `subscript`, `superscript` (mutually exclusive), `color` (sanitized CSS color), `link`, and `entity`.
- **Shortcuts & structure**: `Tab` / `Shift+Tab` indent/outdent nested lists and containers, `Shift+Enter` inserts hard breaks (`\n`), `Enter` / `Mod+Enter` handle multiline code & math blocks, and inline input rules convert `**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, and `==highlight==`.

## Plugin Schema Registry (`@cadrat/core`)

Register custom block schemas, Markdown-style shortcuts, and commands without coupling the kernel to any UI library:

```ts
import { CadratEditor, calloutPlugin, sceneBeatPlugin } from '@cadrat/core';
import { LoroCadratStore } from '@cadrat/crdt-loro';

const store = new LoroCadratStore({ peerId: 1n });
const editor = new CadratEditor(store, {
  plugins: [calloutPlugin, sceneBeatPlugin],
});
```

Built-in reference plugins:

- `calloutPlugin` (`::: ` shortcut, `tone: 'info' | 'warning'`, `setCalloutTone` command)
- `sceneBeatPlugin` (`@@ ` shortcut, `expanded: boolean`, `toggleBeatExpanded` command)

Custom block types are preserved natively through `LoroCadratStore`. On the DOM side, `CadratDomView` accepts `customBlockRenderers` and isolates each custom renderer in a per-block `try/catch` error boundary so a broken plugin cannot crash the editor surface.

## Local-First Dual-Track Storage (`@cadrat/storage`)

Cadrat avoids proprietary lock-in by splitting persistence into two complementary tracks:

- **Readable `.md`**: Clean GFM Markdown for Git diffs, grep, and external editors.
- **Lossless `.cadrat/` sidecar JSON**: Contains the base64-encoded CRDT snapshot (using pure JS base64 with zero `btoa`/`Buffer` globals), document ID, timestamp, and optional domain `shadowState`.

Key helpers:

- `exportDualTrack(store, { docId, shadowState })`
- `importDualTrack(store, bundle)` — restores lossless CRDT + shadow state when `sidecar` is present, or cold-imports plain external Markdown otherwise.
- `detectExternalMarkdownDrift(store, externalMarkdown)` — detects edits made outside Cadrat.
- `reconcileExternalMarkdown(store, externalMarkdown)` — surgically aligns common prefix/suffix blocks to preserve untouched `BlockId`s, updates middle blocks in place, and commits the entire import as 1 atomic Undo step.
- `MemoryPersistenceAdapter`, `IndexedDbPersistenceAdapter`, `OpfsPersistenceAdapter` (with `createBrowserPersistenceAdapter()` auto-fallback), `MultiDocStorageManager` (shared shadow state across chapters), and `attachAutoSave(...)`.

## Virtual Windowing & Progressive `EditContext` (`@cadrat/dom`)

For 50,000+ character documents (1,500+ blocks):

- `VirtualWindowCalculator` mounts only the visible viewport slice plus `overscan` rows and maintains `paddingTop` / `paddingBottom` spacers while batching row height measurements after DOM writes.
- Unmounted rows stay alive inside `LoroCadratStore`'s incremental snapshot cache so single-block edits never trigger full-document `toDelta()` rescans.
- When `virtualScroll` is disabled, blocks below the initial fold (`index >= 20`) opt into `content-visibility: auto`.
- `supportsEditContext` and `attachEditContextToBlock` provide an opt-in progressive enhancement path for Chromium's `EditContext API`, falling back seamlessly to `contenteditable="plaintext-only"` on Firefox and Safari.
