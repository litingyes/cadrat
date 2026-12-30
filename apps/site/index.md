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
      text: Try Live Demo
      link: /demo/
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
