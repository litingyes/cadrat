import type { CadratProposalStore } from '@cadrat/ai';
import type { CadratEditor, EditorChangeEvent } from '@cadrat/core';
import {
  CadratDomView,
  type RemoteCursorRange,
  type SelectionRectContext,
  type SlashTriggerContext,
} from '@cadrat/dom';

/**
 * Framework-agnostic <cadrat-editor> Custom Element.
 *
 * Uses Light DOM intentionally so CSS Custom Highlight API overlays, cross-block Selection,
 * and host stylesheets work consistently across Chromium, Firefox, and Safari/WebKit.
 * Implements connectedMoveCallback() to preserve editor state across Element.prototype.moveBefore().
 */
export class CadratEditorElement extends HTMLElement {
  private _editor: CadratEditor | null = null;
  private _proposals: CadratProposalStore | null = null;
  private _proposalContainer: HTMLElement | null = null;
  private _remotePresences: RemoteCursorRange[] = [];
  private _showAnchorLabels = false;
  private _eagerBlockCount = 20;
  private _view: CadratDomView | null = null;
  private _unsubChange: (() => void) | null = null;
  private _connected = false;
  private _moved = false;

  get view(): CadratDomView | null {
    return this._view;
  }

  get editor(): CadratEditor | null {
    return this._editor;
  }

  set editor(value: CadratEditor | null) {
    if (this._editor === value) return;
    this._editor = value;
    if (this._connected) {
      this.mountView();
    }
  }

  get proposals(): CadratProposalStore | null {
    return this._proposals;
  }

  set proposals(value: CadratProposalStore | null) {
    this._proposals = value;
    this._view?.bindProposals(value, this._proposalContainer ?? undefined);
  }

  get proposalContainer(): HTMLElement | null {
    return this._proposalContainer;
  }

  set proposalContainer(value: HTMLElement | null) {
    this._proposalContainer = value;
    if (this._view && this._proposals) {
      this._view.bindProposals(this._proposals, value ?? undefined);
    }
  }

  get remotePresences(): RemoteCursorRange[] {
    return this._remotePresences;
  }

  set remotePresences(value: RemoteCursorRange[]) {
    this._remotePresences = value;
    this._view?.setRemotePresences(value);
  }

  get showAnchorLabels(): boolean {
    return this._showAnchorLabels;
  }

  set showAnchorLabels(value: boolean) {
    this._showAnchorLabels = Boolean(value);
    if (this._connected && this._editor) {
      this.mountView();
    }
  }

  get eagerBlockCount(): number {
    return this._eagerBlockCount;
  }

  set eagerBlockCount(value: number) {
    this._eagerBlockCount = value;
  }

  connectedCallback(): void {
    this._connected = true;
    if (this._moved) {
      this._moved = false;
      return;
    }
    this.mountView();
  }

  connectedMoveCallback(): void {
    // Invoked by Element.prototype.moveBefore(); keep existing CadratDomView and caret alive.
    this._moved = true;
  }

  disconnectedCallback(): void {
    this._connected = false;
    this.unmountView();
  }

  private mountView(): void {
    this.unmountView();
    if (!this._editor) return;

    this._view = new CadratDomView(this, this._editor, {
      eagerBlockCount: this._eagerBlockCount,
      showAnchorLabels: this._showAnchorLabels,
      proposalContainer: this._proposalContainer ?? undefined,
      onSlashTrigger: (ctx: SlashTriggerContext | null) => {
        this.dispatchEvent(
          new CustomEvent('cadrat-slash', { detail: ctx, bubbles: true, composed: true }),
        );
      },
      onSelectionChange: (ctx: SelectionRectContext | null) => {
        this.dispatchEvent(
          new CustomEvent('cadrat-selection', { detail: ctx, bubbles: true, composed: true }),
        );
      },
    });

    if (this._proposals) {
      this._view.bindProposals(this._proposals, this._proposalContainer ?? undefined);
    }
    if (this._remotePresences.length > 0) {
      this._view.setRemotePresences(this._remotePresences);
    }

    this._unsubChange = this._editor.subscribe((event: EditorChangeEvent) => {
      this.dispatchEvent(
        new CustomEvent('cadrat-change', { detail: event, bubbles: true, composed: true }),
      );
    });
  }

  private unmountView(): void {
    this._unsubChange?.();
    this._unsubChange = null;
    this._view?.destroy();
    this._view = null;
  }
}

export function defineCadratElement(tagName = 'cadrat-editor'): CustomElementConstructor {
  if (!customElements.get(tagName)) {
    customElements.define(tagName, CadratEditorElement);
  }
  return customElements.get(tagName)!;
}
