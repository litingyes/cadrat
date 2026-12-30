import type { Cursor, Frontiers, TreeID } from 'loro-crdt';
import type { LoroDocModel } from './loro-doc-model';

export type ProposalStatus = 'streaming' | 'ready' | 'conflict' | 'accepted' | 'rejected';

export interface ProposalProvenance {
  source: string;
  ruleId?: string;
  promptSummary: string;
}

export interface ProposalRecord {
  id: string;
  blockId: TreeID;
  baseFrontiers: Frontiers;
  originalStart: number;
  originalEnd: number;
  originalSlice: string;
  startCursor: Cursor;
  endCursor: Cursor;
  proposedText: string;
  reason: string;
  provenance: ProposalProvenance;
  status: ProposalStatus;
  rebased: boolean;
  resolvedStart: number;
  resolvedEnd: number;
  currentSliceAtResolved: string;
}

export class ProposalConflictError extends Error {
  constructor(proposalId: string) {
    super(`Proposal ${proposalId} is in conflict state; review required before applying.`);
    this.name = 'ProposalConflictError';
  }
}

/**
 * Isolated ProposalStore that buffers streaming AI edits outside LoroDoc.
 * Primary CRDT frontiers and UndoManager stay completely untouched until explicit accept.
 */
export class ProposalEngine {
  private readonly proposals = new Map<string, ProposalRecord>();
  private seq = 0;

  constructor(private readonly model: LoroDocModel) {}

  startRangeProposal(params: {
    blockId: TreeID;
    startOffset: number;
    endOffset: number;
    reason: string;
    provenance: ProposalProvenance;
  }): ProposalRecord {
    const text = this.model.getText(params.blockId);
    const start = Math.max(0, Math.min(text.length, params.startOffset));
    const end = Math.max(start, Math.min(text.length, params.endOffset));

    // side=1 on start anchors right of preceding char; side=-1 on end anchors left of following char.
    // Wait: let's keep strict slice integrity verification on finishStreaming so any overlapping
    // insertion or deletion inside [start, end) flips the proposal to 'conflict'.
    const startCursor = this.model.getCursor(params.blockId, start, 1);
    const endCursor = this.model.getCursor(params.blockId, end, -1);

    const id = `prop-${++this.seq}`;
    const record: ProposalRecord = {
      id,
      blockId: params.blockId,
      baseFrontiers: this.model.getFrontiers(),
      originalStart: start,
      originalEnd: end,
      originalSlice: text.slice(start, end),
      startCursor,
      endCursor,
      proposedText: '',
      reason: params.reason,
      provenance: params.provenance,
      status: 'streaming',
      rebased: false,
      resolvedStart: start,
      resolvedEnd: end,
      currentSliceAtResolved: text.slice(start, end),
    };
    this.proposals.set(id, record);
    return { ...record };
  }

  appendChunk(proposalId: string, chunk: string): ProposalRecord {
    const record = this.requireRecord(proposalId);
    if (record.status !== 'streaming') {
      throw new Error(`Cannot stream into proposal ${proposalId} with status ${record.status}`);
    }
    record.proposedText += chunk;
    return { ...record };
  }

  private recomputeResolution(record: ProposalRecord): void {
    const blockText = this.model.getText(record.blockId);
    const rawStart = this.model.resolveCursor(record.startCursor).offset;
    const rawEnd = this.model.resolveCursor(record.endCursor).offset;

    const resolvedStart = Math.max(0, Math.min(blockText.length, rawStart));
    const resolvedEnd = Math.max(resolvedStart, Math.min(blockText.length, rawEnd));
    const currentSlice = blockText.slice(resolvedStart, resolvedEnd);

    record.resolvedStart = resolvedStart;
    record.resolvedEnd = resolvedEnd;
    record.currentSliceAtResolved = currentSlice;
    record.rebased =
      resolvedStart !== record.originalStart || resolvedEnd !== record.originalEnd;

    // Detect if the human modified any character inside the originally targeted span.
    const unchanged = currentSlice === record.originalSlice;
    if (unchanged) {
      record.status = 'ready';
    } else {
      record.status = 'conflict';
    }
  }

  finishStreaming(proposalId: string): ProposalRecord {
    const record = this.requireRecord(proposalId);
    if (record.status !== 'streaming') {
      throw new Error(`Proposal ${proposalId} is not streaming (status: ${record.status})`);
    }
    this.recomputeResolution(record);
    return { ...record };
  }

  refresh(proposalId: string): ProposalRecord {
    const record = this.requireRecord(proposalId);
    if (record.status === 'ready' || record.status === 'conflict') {
      this.recomputeResolution(record);
    }
    return { ...record };
  }

  acceptProposal(proposalId: string, options?: { force?: boolean }): ProposalRecord {
    const record = this.requireRecord(proposalId);
    if (record.status === 'streaming') {
      this.recomputeResolution(record);
    } else if (record.status === 'ready' || record.status === 'conflict') {
      this.recomputeResolution(record);
    } else {
      throw new Error(`Cannot accept proposal ${proposalId} with status ${record.status}`);
    }

    if (record.status === 'conflict' && !options?.force) {
      throw new ProposalConflictError(proposalId);
    }

    // Single atomic CRDT transaction & single UndoManager step.
    this.model.replaceRange(
      record.blockId,
      record.resolvedStart,
      record.resolvedEnd,
      record.proposedText,
      true,
      `ai-accept:${record.id}`,
    );
    record.status = 'accepted';
    return { ...record };
  }

  rejectProposal(proposalId: string): ProposalRecord {
    const record = this.requireRecord(proposalId);
    if (record.status === 'accepted') {
      throw new Error(`Cannot reject already accepted proposal ${proposalId}`);
    }
    record.status = 'rejected';
    return { ...record };
  }

  get(proposalId: string): ProposalRecord | undefined {
    const rec = this.proposals.get(proposalId);
    return rec ? { ...rec } : undefined;
  }

  private requireRecord(proposalId: string): ProposalRecord {
    const rec = this.proposals.get(proposalId);
    if (!rec) {
      throw new Error(`Unknown proposal: ${proposalId}`);
    }
    return rec;
  }
}
