import type { CadratStore, Diagnostic } from '@cadrat/core';
import type { CadratProposalStore } from './proposal-store.js';
import type { AgentToolCall, Proposal } from './types.js';

export type AgentToolResult =
  | { kind: 'proposal'; proposal: Proposal }
  | { kind: 'diagnostic'; diagnostic: Diagnostic };

let diagSeq = 0;

/**
 * Routes standardized Agent tool calls into non-destructive reviewable proposals
 * or validated Diagnostic records. Never silently overwrites human prose.
 */
export function executeAgentTool(
  store: CadratStore,
  proposals: CadratProposalStore,
  call: AgentToolCall,
): AgentToolResult {
  if (call.tool === 'replace_block') {
    const draft = proposals.startBlockPatch({
      op: 'replace',
      targetBlockId: call.targetBlockId,
      blocks: call.blocks,
      reason: call.reason,
      provenance: call.provenance,
    });
    const ready = proposals.finishStreaming(draft.id);
    return { kind: 'proposal', proposal: ready };
  }

  if (call.tool === 'insert_after') {
    const draft = proposals.startBlockPatch({
      op: 'insert_after',
      targetBlockId: call.targetBlockId,
      blocks: call.blocks,
      reason: call.reason,
      provenance: call.provenance,
    });
    const ready = proposals.finishStreaming(draft.id);
    return { kind: 'proposal', proposal: ready };
  }

  if (call.tool === 'propose_range_edit') {
    const draft = proposals.startInlinePatch({
      blockId: call.targetBlockId,
      startOffset: call.startOffset,
      endOffset: call.endOffset,
      reason: call.reason,
      provenance: call.provenance,
    });
    proposals.appendChunk(draft.id, call.proposedText);
    const ready = proposals.finishStreaming(draft.id);
    return { kind: 'proposal', proposal: ready };
  }

  const block = store.getBlock(call.targetBlockId);
  if (!block) {
    throw new Error(`Diagnostic target block not found: ${call.targetBlockId}`);
  }
  const start = Math.max(0, Math.min(block.length, call.start));
  const end = Math.max(start, Math.min(block.length, call.end));
  return {
    kind: 'diagnostic',
    diagnostic: {
      id: `agent-diag-${++diagSeq}`,
      blockId: block.id,
      start,
      end,
      severity: call.severity,
      ruleId: call.ruleId,
      message: call.message,
      source: call.source ?? 'agent',
      ...(call.quickFix ? { quickFix: call.quickFix } : {}),
    },
  };
}
