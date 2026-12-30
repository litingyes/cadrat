import type { BlockNode, CadratEditor, Diagnostic } from '@cadrat/core';
import type {
  ShadowAnalysisResult,
  ShadowProjector,
  ShadowWorkerRequest,
  ShadowWorkerResponse,
  StateDiffProposal,
  WorkerTransport,
} from './types.js';

export interface ShadowStateSnapshot<TState> {
  state: TState;
  diagnostics: Diagnostic[];
  stateDiffs: StateDiffProposal[];
  pendingDiffs: StateDiffProposal[];
}

type TimerHandle = unknown;
const hostTimers = globalThis as unknown as {
  setTimeout: (cb: () => void, ms: number) => TimerHandle;
  clearTimeout: (handle: TimerHandle) => void;
};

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
  private debounceTimer: TimerHandle | null = null;
  private lastDiagKey = '';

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
      const diagKey = this.diagnostics.map((d) => `${d.id}:${d.start}:${d.end}:${d.ruleId}`).join('|');
      if (diagKey !== this.lastDiagKey) {
        this.lastDiagKey = diagKey;
        this.boundEditor.setDiagnostics(this.diagnostics);
      }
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
      if (evt.reason !== 'store') return;
      const blocks = editor.getBlocks();
      if (this.transport && blocks.length > 200) {
        if (this.debounceTimer !== null) {
          hostTimers.clearTimeout(this.debounceTimer);
        }
        this.debounceTimer = hostTimers.setTimeout(() => {
          this.debounceTimer = null;
          if (this.boundEditor) {
            this.analyze(this.boundEditor.getBlocks());
          }
        }, 60);
      } else {
        this.analyze(blocks);
      }
    });
    this.analyze(editor.getBlocks());
    return () => this.unbindEditor();
  }

  unbindEditor(): void {
    if (this.debounceTimer !== null) {
      hostTimers.clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.unsubEditor?.();
    this.unsubEditor = null;
    this.boundEditor = null;
    this.lastDiagKey = '';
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
