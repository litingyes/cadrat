import type { BlockNode, CadratEditor, Diagnostic } from '@cadrat/core';
import type {
  ShadowAnalysisResult,
  ShadowProjector,
  ShadowWorkerRequest,
  ShadowWorkerResponse,
  StateDiffProposal,
  WorkerTransport,
} from './types';

export interface ShadowStateSnapshot<TState> {
  state: TState;
  diagnostics: Diagnostic[];
  stateDiffs: StateDiffProposal[];
  pendingDiffs: StateDiffProposal[];
}

export class ShadowStateBus<TState> {
  private state: TState;
  private diagnostics: Diagnostic[] = [];
  private stateDiffs: StateDiffProposal[] = [];
  private readonly settledDiffs = new Map<string, 'accepted' | 'rejected'>();
  private lastBlocks: BlockNode[] = [];
  private readonly listeners = new Set<(snap: ShadowStateSnapshot<TState>) => void>();
  private readonly unsubWorker: (() => void) | null;
  private unsubEditor: (() => void) | null = null;
  private boundEditor: CadratEditor | null = null;
  private requestSeq = 0;
  private latestProcessedSeq = 0;

  constructor(
    private readonly projector: ShadowProjector<TState>,
    private readonly transport?: WorkerTransport,
    initialState?: TState,
  ) {
    this.state = initialState !== undefined ? initialState : projector.initialState();
    this.unsubWorker = transport
      ? transport.onMessage((msg) => {
          const res = msg as ShadowWorkerResponse;
          if (!res || res.type !== 'result' || res.id < this.latestProcessedSeq) return;
          this.latestProcessedSeq = res.id;
          this.commitResult(res.result);
        })
      : null;
  }

  getSnapshot(): ShadowStateSnapshot<TState> {
    return {
      state: this.state,
      diagnostics: [...this.diagnostics],
      stateDiffs: this.stateDiffs.map((d) => ({ ...d })),
      pendingDiffs: this.stateDiffs.filter((d) => d.status === 'pending').map((d) => ({ ...d })),
    };
  }

  subscribe(listener: (snap: ShadowStateSnapshot<TState>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private commitResult(result: ShadowAnalysisResult): void {
    this.diagnostics = result.diagnostics;
    const mergedDiffs: StateDiffProposal[] = [];
    for (const incoming of result.stateDiffs) {
      const settled = this.settledDiffs.get(incoming.id);
      mergedDiffs.push(settled ? { ...incoming, status: settled } : { ...incoming, status: 'pending' });
    }
    this.stateDiffs = mergedDiffs;

    if (this.boundEditor) {
      this.boundEditor.setDiagnostics(this.diagnostics);
    }
    this.emit();
  }

  analyze(blocks: BlockNode[]): void {
    this.lastBlocks = blocks;
    if (this.transport) {
      const req: ShadowWorkerRequest<TState> = {
        id: ++this.requestSeq,
        type: 'analyze',
        blocks,
        state: this.state,
      };
      this.transport.postMessage(req);
      return;
    }
    const result = this.projector.analyze(blocks, this.state);
    this.commitResult(result);
  }

  bindToEditor(editor: CadratEditor): () => void {
    this.unbindEditor();
    this.boundEditor = editor;
    this.unsubEditor = editor.subscribe((evt) => {
      if (evt.reason === 'store') {
        this.analyze(editor.getBlocks());
      }
    });
    this.analyze(editor.getBlocks());
    return () => this.unbindEditor();
  }

  unbindEditor(): void {
    this.unsubEditor?.();
    this.unsubEditor = null;
    this.boundEditor = null;
  }

  acceptStateDiff(diffId: string): boolean {
    const target = this.stateDiffs.find((d) => d.id === diffId);
    if (!target || target.status !== 'pending') return false;
    this.state = this.projector.applyDiff(this.state, target);
    this.settledDiffs.set(diffId, 'accepted');
    target.status = 'accepted';
    // Re-analyze immediately so cleared contradictions disappear right away.
    this.analyze(this.boundEditor ? this.boundEditor.getBlocks() : this.lastBlocks);
    return true;
  }

  rejectStateDiff(diffId: string): boolean {
    const target = this.stateDiffs.find((d) => d.id === diffId);
    if (!target || target.status !== 'pending') return false;
    this.settledDiffs.set(diffId, 'rejected');
    target.status = 'rejected';
    this.emit();
    return true;
  }

  destroy(): void {
    this.unbindEditor();
    this.unsubWorker?.();
    this.transport?.terminate?.();
    this.listeners.clear();
  }
}
