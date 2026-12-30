import type { InlineRun } from '@cadrat/core';

/**
 * Renders CRDT inline runs as minimal flat DOM nodes without innerHTML.
 * Only structural marks (bold, italic, code, link, entity) live in DOM;
 * transient visual decorations use CSS Custom Highlight API.
 */
export function renderInlineRuns(container: HTMLElement, runs: InlineRun[]): void {
  const frag = document.createDocumentFragment();
  if (runs.length === 0) {
    container.replaceChildren(frag);
    return;
  }

  for (const run of runs) {
    const m = run.marks;
    if (!m) {
      frag.append(document.createTextNode(run.text));
      continue;
    }

    let node: Node = document.createTextNode(run.text);
    if (m.code) {
      const code = document.createElement('code');
      code.append(node);
      node = code;
    }
    if (m.italic) {
      const em = document.createElement('em');
      em.append(node);
      node = em;
    }
    if (m.bold) {
      const strong = document.createElement('strong');
      strong.append(node);
      node = strong;
    }
    if (m.entity) {
      const span = document.createElement('span');
      span.className = 'cadrat-entity';
      span.dataset.entity = m.entity;
      span.append(node);
      node = span;
    }
    if (m.link) {
      const anchor = document.createElement('a');
      anchor.className = 'cadrat-link';
      anchor.href = m.link;
      anchor.rel = 'noopener noreferrer';
      anchor.append(node);
      node = anchor;
    }
    frag.append(node);
  }

  container.replaceChildren(frag);
}
