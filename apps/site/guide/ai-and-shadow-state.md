# AI Proposals & Shadow State

Cadrat treats **human-in-the-loop AI editing** and **background domain linting** as first-class kernel primitives instead of bolted-on editor widgets.

## Dual Representation (`Doc ↔ Anchored Markdown`)

Agents read and reason over compact **Anchored Markdown** rather than bloated HTML trees:

```text
[b:7k2m] ## 第三十七章 残碑与青玉佩
[b:9x1p] 雨丝斜织在青石巷尽头，**林渊**按住左肩暗伤，袖中@[青玉佩](prop:jade)微微发烫。
```

- `extractAgentContext(store, { targetBlockId })` extracts the heading breadcrumb path, surrounding block window, current CRDT `FrontierSnapshot`, anchored Markdown, and token estimate.
- Measured payload reduction vs. equivalent styled HTML is **83.9%** in the 20-block core benchmark (`1,011` vs `6,281` chars) and **92.7%** in Stage 0 Probe 4 (`192` vs `2,635` chars).

## Non-Destructive Proposal State Machine

All AI mutations flow through `CadratProposalStore` (`@cadrat/ai`), isolated from the primary `LoroDoc` and `UndoManager`:

```text
streaming ──► ready ──(accept)──► accepted (1 atomic CRDT commit, 1 Undo step)
    │           │
    │           └──(reject)──► rejected (zero CRDT / Undo residue)
    │
    └──(overlapping human edit)──► conflict (blocks blind accept until reviewed)
```

Supported proposal kinds:

- `inline_ghost`: Single-anchor continuation preview (`Tab` accepts, `Esc` rejects).
- `inline_patch`: Range replacement pinned by start/end `AnchorToken` cursors.
- `block_patch`: Multi-block `replace`, `insert_after`, or `delete` committed atomically.

## Standard Agent Tools & Diagnostic Quick-Fixes

`executeAgentTool(store, proposals, call)` routes four standardized tool calls without ever silently overwriting human prose:

- `replace_block`
- `insert_after`
- `propose_range_edit`
- `emit_diagnostic` (supports optional `quickFix?: { label, replacement, reason? }`)

In the Playground (`/playground`), clicking a diagnostic's **一键修复** button turns `d.quickFix` into a reviewable `inline_patch` proposal so every automated fix still passes through explicit human approval and single-step Undo.

## Shadow State & Domain Linter Bus

`@cadrat/state` provides `ShadowStateBus<TState>` with a runtime-agnostic `WorkerTransport` (zero DOM or `Worker` globals inside the package):

- **Reverse checks (`State → Doc`)**: Emits anchored `Diagnostic` records rendered via `CSS.highlights` wavy underlines:
  - `fiction/injury-contradiction` (with `quickFix`)
  - `fiction/injury-reminder`
  - `fiction/item-owner-contradiction` (with `quickFix`)
  - `fiction/knowledge-leak` (with `quickFix`)
  - `fiction/anti-slop` (with `quickFix`)
- **Forward extraction (`Doc → State`)**: Emits reviewable `StateDiffProposal` cards covering injury recovery, item ownership transfers, learned secrets, and resolved foreshadowings.
- **Large-document responsiveness**: For documents over 200 blocks attached to an async `WorkerTransport`, `ShadowStateBus` debounces analysis (60 ms) and skips redundant `setDiagnostics` broadcasts when the diagnostic set has not changed.

## BYOK Streaming Providers (Stage 6)

`@cadrat/ai` ships runtime-agnostic streaming LLM provider adapters with SSE decoding (`parseSseLines`) safe across arbitrary UTF-8 chunk boundaries:

- `createOpenAICompatibleProvider({ baseUrl, apiKey, model, fetch? })`
- `createAnthropicProvider({ baseUrl?, apiKey, model, fetch? })`
- `createLocalDemoProvider({ chunkDelayMs? })` (zero-key deterministic offline generator)
- `streamProposalFromProvider(store, proposals, provider, options)`: Pins proposals with CRDT anchors, handles mid-stream non-overlapping rebase and overlapping `conflict` states, and guarantees zero CRDT/Undo residue on `AbortController.abort()`.

In the Playground (`/playground`), BYOK credentials stay strictly in React memory and are never written to IndexedDB, CRDT history, or `.cadrat/` sidecars.
