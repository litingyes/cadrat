interface EditContextLike {
  text: string;
  updateText(rangeStart: number, rangeEnd: number, text: string): void;
  addEventListener(type: 'textupdate', listener: (ev: Event) => void): void;
}

interface TextUpdateEventLike extends Event {
  updateRangeStart: number;
  updateRangeEnd: number;
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export function supportsEditContext(): boolean {
  return typeof window !== 'undefined' && 'EditContext' in window;
}

/**
 * Experimental opt-in EditContext adapter for Chromium 121+.
 * No-ops gracefully on engines without EditContext (Firefox, Safari).
 */
export function attachEditContextToBlock(
  el: HTMLElement,
  initialText: string,
  onTextUpdate: (update: {
    start: number;
    end: number;
    text: string;
    selectionStart: number;
    selectionEnd: number;
  }) => void,
): (() => void) | null {
  if (!supportsEditContext()) return null;
  const ctor = (window as unknown as { EditContext?: new (init?: { text?: string }) => EditContextLike }).EditContext;
  if (typeof ctor !== 'function') return null;

  const ctx = new ctor({ text: initialText });
  const target = el as HTMLElement & { editContext?: EditContextLike | null };
  target.editContext = ctx;

  ctx.addEventListener('textupdate', (rawEvent) => {
    const ev = rawEvent as TextUpdateEventLike;
    onTextUpdate({
      start: ev.updateRangeStart,
      end: ev.updateRangeEnd,
      text: ev.text,
      selectionStart: ev.selectionStart,
      selectionEnd: ev.selectionEnd,
    });
  });

  return () => {
    if (target.editContext === ctx) {
      target.editContext = null;
    }
  };
}
