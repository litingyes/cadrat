import type {
  BlockAttrs,
  BlockId,
  BlockProvenance,
  BlockType,
  DiagnosticSeverity,
  DiagnosticQuickFix,
  FrontierSnapshot,
  AnchorToken,
} from '@cadrat/core';

export type ProposalKind = 'inline_ghost' | 'inline_patch' | 'block_patch';

export type ProposalStatus = 'streaming' | 'ready' | 'conflict' | 'accepted' | 'rejected';

export interface ProposalProvenance {
  source: string;
  model?: string;
  ruleId?: string;
  promptSummary: string;
  citations?: string[];
}

export interface BaseProposal {
  id: string;
  kind: ProposalKind;
  targetBlockId: BlockId;
  baseFrontier: FrontierSnapshot;
  reason: string;
  provenance: ProposalProvenance;
  status: ProposalStatus;
  rebased: boolean;
}

export interface InlineGhostProposal extends BaseProposal {
  kind: 'inline_ghost';
  anchor: AnchorToken;
  originalOffset: number;
  resolvedOffset: number;
  proposedText: string;
}

export interface InlinePatchProposal extends BaseProposal {
  kind: 'inline_patch';
  startAnchor: AnchorToken;
  endAnchor: AnchorToken;
  originalStart: number;
  originalEnd: number;
  originalSlice: string;
  resolvedStart: number;
  resolvedEnd: number;
  currentSliceAtResolved: string;
  proposedText: string;
}

export interface ProposedBlockInput {
  type?: BlockType;
  attrs?: BlockAttrs;
  text: string;
  provenance?: BlockProvenance;
}

export interface BlockPatchProposal extends BaseProposal {
  kind: 'block_patch';
  op: 'replace' | 'insert_after' | 'delete';
  originalText: string;
  currentText: string;
  blocks: ProposedBlockInput[];
}

export type Proposal = InlineGhostProposal | InlinePatchProposal | BlockPatchProposal;

export class ProposalConflictError extends Error {
  constructor(proposalId: string) {
    super(`Proposal ${proposalId} is in conflict state; human review required before applying.`);
    this.name = 'ProposalConflictError';
  }
}

export interface AgentContextResult {
  headingPath: string[];
  targetBlockId: BlockId;
  surroundingBlockIds: BlockId[];
  anchoredMarkdown: string;
  frontier: FrontierSnapshot;
  estimatedTokens: number;
  shadowHints?: string[];
}

export type AgentToolCall =
  | {
      tool: 'replace_block';
      targetBlockId: BlockId;
      blocks: ProposedBlockInput[];
      reason: string;
      provenance: ProposalProvenance;
    }
  | {
      tool: 'insert_after';
      targetBlockId: BlockId;
      blocks: ProposedBlockInput[];
      reason: string;
      provenance: ProposalProvenance;
    }
  | {
      tool: 'propose_range_edit';
      targetBlockId: BlockId;
      startOffset: number;
      endOffset: number;
      proposedText: string;
      reason: string;
      provenance: ProposalProvenance;
    }
  | {
      tool: 'emit_diagnostic';
      targetBlockId: BlockId;
      start: number;
      end: number;
      severity: DiagnosticSeverity;
      ruleId: string;
      message: string;
      source?: string;
      quickFix?: DiagnosticQuickFix;
    };
