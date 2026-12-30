---
layout: home

hero:
  name: "Cadrat"
  text: "CRDT-Native Editor Kernel for Human-AI Co-Editing"
  tagline: "Built on Loro CRDT, per-block plaintext-only + beforeinput, and zero-DOM CSS Custom Highlight API overlays."
  actions:
    - theme: brand
      text: Get Started
      link: /guide/getting-started
    - theme: alt
      text: Try Live Demo
      link: /demo/

features:
  - title: CRDT-Native (Loro)
    details: Movable block tree, Peritext-style rich text, stable cursor anchors, frontier-based time travel, and local-first persistence as a single source of truth.
  - title: Zero-DOM Decoration Layer
    details: Render search hits, remote selections, continuity diagnostics, and AI diff markers via CSS Custom Highlight API without splitting text nodes or triggering reflows.
  - title: AI Proposal & Shadow State
    details: Dual representation (Doc ↔ Anchored Markdown), isolated streaming proposals with optimistic rebase and conflict detection, and Worker-side domain linters.
  - title: Framework-Agnostic Web Standards
    details: Built on plaintext-only, beforeinput, content-visibility, and Web Components — no legacy shims or heavy UI framework lock-in.
---
