---
layout: home

hero:
  name: "Cadrat"
  text: "CRDT-Native Editor Kernel for Human-AI Co-Editing"
  tagline: "v1.0.0 — Loro CRDT, plaintext-only + beforeinput, zero-DOM CSS Custom Highlight API, AI Proposals, Shadow State, and Local-First Dual-Track Storage."
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Open Playground
      link: /playground
    - theme: alt
      text: Packages & Benchmarks
      link: /guide/packages-and-benchmarks

features:
  - title: CRDT-Native (Loro)
    details: Movable block tree, Peritext-style rich text, incremental block snapshot caching, stable cursor anchors, and 10,000-op 5-peer chaos convergence.
  - title: Zero-DOM Decoration Layer
    details: Render search hits, remote selections, continuity diagnostics, and AI diff markers via CSS Custom Highlight API with 0 DOM mutations.
  - title: AI Proposal & Shadow State
    details: Anchored Markdown (83.9% smaller than styled HTML), isolated streaming proposals, diagnostic quick-fix patches, and Worker-side domain linters.
  - title: Plugins, Storage & Virtual Scroll
    details: Schema plugin registry with per-block error boundaries, dual-track .md + .cadrat/ sidecar persistence, and 1,500-block (~110k-char) virtual windowing at ~17 ms P95.
---

## Architecture at a Glance

Cadrat decouples collaborative document state, semantic reasoning, streaming AI proposals, and native DOM rendering into four independent layers:

- **Layer 1 — CRDT Document Kernel (`@cadrat/core`, `@cadrat/crdt-loro`)**: Movable block tree, Peritext-style rich text, stable base64 cursor anchors, and Frontier time-travel backed by Loro CRDT.
- **Layer 2 — Shadow State & Domain Linter Bus (`@cadrat/state`)**: Incremental Web Worker projection connecting prose to structured domain state with anchored continuity diagnostics and forward state-diff proposals.
- **Layer 3 — AI Proposal Protocol (`@cadrat/ai`)**: Anchored Markdown (`[b:shortId]`) serialization, isolated streaming proposals (`inline_ghost`, `inline_patch`, `block_patch`), optimistic rebase, and conflict detection.
- **Layer 4 — Native Web View (`@cadrat/dom`, `@cadrat/wc`, `@cadrat/react`)**: Per-block `contenteditable="plaintext-only"` with `beforeinput`, `CSS Custom Highlight API` overlays with zero DOM mutations, and virtual windowing for 50k+ character documents.

## Quick Start

```bash
pnpm install
pnpm verify
pnpm dev:site
```

Explore the [Getting Started guide](/guide/getting-started), test the full workbench in the [Playground](/playground), or review measured numbers in [Packages & Benchmarks](/guide/packages-and-benchmarks).

