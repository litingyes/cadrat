import { sanitizeCssColor, sanitizeHref, type InlineRun } from '@cadrat/core';

/**
 * Renders CRDT inline runs as minimal flat DOM nodes without innerHTML.
 * Only structural marks live in DOM; transient visual decorations use CSS Custom Highlight API.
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
    if (m.subscript) {
      const sub = document.createElement('sub');
      sub.append(node);
      node = sub;
    }
    if (m.superscript) {
      const sup = document.createElement('sup');
      sup.append(node);
      node = sup;
    }
    if (m.underline) {
      const u = document.createElement('u');
      u.append(node);
      node = u;
    }
    if (m.strike) {
      const s = document.createElement('s');
      s.append(node);
      node = s;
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
    if (m.highlight) {
      const mark = document.createElement('mark');
      mark.className = 'cadrat-highlight';
      if (typeof m.highlight === 'string') {
        const safeBg = sanitizeCssColor(m.highlight);
        if (safeBg) mark.style.backgroundColor = safeBg;
      }
      mark.append(node);
      node = mark;
    }
    if (m.color) {
      const safeColor = sanitizeCssColor(m.color);
      if (safeColor) {
        const span = document.createElement('span');
        span.className = 'cadrat-color';
        span.style.color = safeColor;
        span.append(node);
        node = span;
      }
    }
    if (m.entity) {
      const span = document.createElement('span');
      span.className = 'cadrat-entity';
      span.dataset.entity = m.entity;
      span.append(node);
      node = span;
    }
    if (m.link) {
      const safeHref = sanitizeHref(m.link);
      if (safeHref) {
        const anchor = document.createElement('a');
        anchor.className = 'cadrat-link';
        anchor.href = safeHref;
        anchor.rel = 'noopener noreferrer';
        anchor.append(node);
        node = anchor;
      }
    }
    frag.append(node);
  }

  container.replaceChildren(frag);
}
