import './styles.css';
import { supportsCustomHighlights } from './core/highlight-registry';
import { mountProbe1, type Probe1Api } from './probes/probe1-selection';
import { mountProbe2, type Probe2Api } from './probes/probe2-ime-crdt';
import { mountProbe3, type Probe3Api } from './probes/probe3-highlight';
import { mountProbe4, type Probe4Api } from './probes/probe4-ai-rebase';

type ProbeId = 'probe1' | 'probe2' | 'probe3' | 'probe4';

interface SpikeGlobalApi {
  capabilities: {
    customHighlight: boolean;
    plaintextOnly: boolean;
    contentVisibility: boolean;
    moveBefore: boolean;
  };
  switchTab: (id: ProbeId) => void;
  probe1: Probe1Api;
  probe2: Probe2Api;
  probe3: Probe3Api;
  probe4: Probe4Api;
}

declare global {
  interface Window {
    __cadratSpike?: SpikeGlobalApi;
  }
}

function detectPlaintextOnly(): boolean {
  const div = document.createElement('div');
  div.setAttribute('contenteditable', 'plaintext-only');
  return div.contentEditable === 'plaintext-only';
}

function renderCapabilities(): SpikeGlobalApi['capabilities'] {
  const caps = {
    customHighlight: supportsCustomHighlights(),
    plaintextOnly: detectPlaintextOnly(),
    contentVisibility:
      typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
        ? CSS.supports('content-visibility', 'auto')
        : false,
    moveBefore: typeof Element !== 'undefined' && 'moveBefore' in Element.prototype,
  };

  const badges = document.getElementById('capability-badges')!;
  const items: [string, boolean][] = [
    ['CSS.highlights', caps.customHighlight],
    ['plaintext-only', caps.plaintextOnly],
    ['content-visibility', caps.contentVisibility],
    ['moveBefore', caps.moveBefore],
  ];
  badges.replaceChildren(
    ...items.map(([label, ok]) => {
      const span = document.createElement('span');
      span.className = `badge ${ok ? 'ok' : 'warn'}`;
      span.textContent = `${label}: ${ok ? '✓' : 'fallback'}`;
      return span;
    }),
  );
  return caps;
}

function setupTabs(): (id: ProbeId) => void {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.tabs [role="tab"]'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.probe-panel'));

  const switchTab = (id: ProbeId) => {
    for (const tab of tabs) {
      const active = tab.dataset.probe === id;
      tab.setAttribute('aria-selected', String(active));
    }
    for (const panel of panels) {
      const active = panel.id === `panel-${id}`;
      panel.hidden = !active;
      panel.setAttribute('aria-hidden', String(!active));
      panel.classList.toggle('active', active);
    }
  };

  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      const id = tab.dataset.probe as ProbeId | undefined;
      if (id) switchTab(id);
    });
  }
  return switchTab;
}

const capabilities = renderCapabilities();
const switchTab = setupTabs();

const probe1 = mountProbe1(document.getElementById('panel-probe1')!);
const probe2 = mountProbe2(document.getElementById('panel-probe2')!);
const probe3 = mountProbe3(document.getElementById('panel-probe3')!);
const probe4 = mountProbe4(document.getElementById('panel-probe4')!);

window.__cadratSpike = {
  capabilities,
  switchTab,
  probe1,
  probe2,
  probe3,
  probe4,
};
