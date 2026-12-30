# Architecture

Cadrat separates document truth, semantic checking, AI proposals, and browser rendering into four decoupled layers.

## Four-Layer Stack

```text
Layer 4  Native Web View & Zero-DOM Overlay
         plaintext-only + beforeinput · Hybrid Selection · IME Sandbox
         CSS Custom Highlight Registry · content-visibility: auto

Layer 3  AI Native Protocol & Proposal Layer
         Doc ↔ Anchored Markdown ([b:shortId]) · Isolated Proposal Store
         Streaming Ghost Text / Inline Diff · Frontier Rebase & Conflict

Layer 2  Shadow State & Domain Linter Bus
         Incremental Web Worker projection · Entity/Timeline/Foreshadowing graph
         Anchored Diagnostics (wavy underlines) · State Diff cards

Layer 1  CRDT Document Kernel (Loro)
         LoroTree (movable blocks) · LoroText (rich text) · Cursor anchors
         Frontiers time travel · Atomic UndoManager · Local-first storage
```

## Three Rendering Channels

Because `CSS Custom Highlight API` supports only paint properties (`color`, `background-color`, `text-decoration`, `text-shadow`, and text strokes), Cadrat keeps three distinct rendering channels:

1. **Persistent inline structure** (`strong`, `em`, `a`, entity tags) backed by CRDT rich text marks.
2. **Zero-DOM decorations** (search matches, remote cursors, linter wavy underlines, AI deletions, virtual cross-block selection) rendered through `CSS.highlights` with priority layering and viewport scoping.
3. **Layout-changing transient proposals** (streaming AI insertions, accept/reject action bars) mounted outside the main CRDT document and Undo stack until explicitly accepted.

## Non-Destructive AI Co-Editing

- Streaming AI tokens never mutate the primary `LoroDoc` or pollute `UndoManager`.
- Every proposal pins its target range using Loro `Cursor` anchors and records `baseFrontiers`.
- Edits made by a human outside the target span rebase automatically; overlapping edits transition the proposal into a `conflict` state requiring explicit review.
- Accepting a multi-block proposal commits in a single atomic transaction so one `Cmd+Z` / `Ctrl+Z` restores the prior document state.
