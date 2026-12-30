import type { BlockId, BlockNode, Diagnostic } from '@cadrat/core';

export type ShadowEntityType = 'character' | 'item' | 'timeline' | 'foreshadowing';

export type StateDiffStatus = 'pending' | 'accepted' | 'rejected';

export interface StateDiffProposal {
  id: string;
  entityType: ShadowEntityType;
  entityId: string;
  field: string;
  before: unknown;
  after: unknown;
  sourceBlockId: BlockId;
  evidence: string;
  status: StateDiffStatus;
}

export interface ShadowAnalysisResult {
  diagnostics: Diagnostic[];
  stateDiffs: StateDiffProposal[];
}

export interface ShadowProjector<TState> {
  id: string;
  initialState(): TState;
  analyze(blocks: BlockNode[], state: TState): ShadowAnalysisResult;
  applyDiff(state: TState, diff: StateDiffProposal): TState;
}

export interface ShadowWorkerRequest<TState> {
  id: number;
  type: 'analyze';
  blocks: BlockNode[];
  state: TState;
}

export interface ShadowWorkerResponse {
  id: number;
  type: 'result';
  result: ShadowAnalysisResult;
}

/**
 * Runtime-agnostic message transport (compatible with Web Worker, MessagePort,
 * Node worker_threads, or in-memory test harnesses).
 */
export interface WorkerTransport {
  postMessage(message: unknown): void;
  onMessage(handler: (message: unknown) => void): () => void;
  terminate?(): void;
}
