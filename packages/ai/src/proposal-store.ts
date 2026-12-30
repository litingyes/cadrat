import type { BlockId, CadratStore } from '@cadrat/core';
import {
  ProposalConflictError,
  type BlockPatchProposal,
  type InlineGhostProposal,
  type InlinePatchProposal,
  type Proposal,
  type ProposalProvenance,
  type ProposedBlockInput,
} from './types.js';

function cloneProposal(p: Proposal): Proposal {
  if (p.kind === 'block_patch') {
    return { ...p, blocks: p.blocks.map((b) => ({ ...b })) };
  }
  return { ...p };
}

/**
 * Isolated non-destructive Proposal store.
 * Streaming AI edits never touch primary CRDT frontiers or UndoManager until explicit Accept.
 */
export class CadratProposalStore {
  private readonly records = new Map<string, Proposal>();
  private readonly listeners = new Set<() => void>();
  private seq = 0;

  constructor(readonly store: CadratStore) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private nextId(prefix: string): string {
    return `${prefix}-${++this.seq}`;
  }

  private requireRecord(id: string): Proposal {
    const rec = this.records.get(id);
    if (!rec) throw new Error(`Unknown proposal: ${id}`);
    return rec;
  }

  startInlineGhost(params: {
    blockId: BlockId;
    offset: number;
    reason: string;
    provenance: ProposalProvenance;
  }): InlineGhostProposal {
    const text = this.store.getText(params.blockId);
    const offset = Math.max(0, Math.min(text.length, params.offset));
    const anchor = this.store.createAnchor(params.blockId, offset, 1);

    const record: InlineGhostProposal = {
      id: this.nextId('ghost'),
      kind: 'inline_ghost',
      targetBlockId: params.blockId,
      baseFrontier: this.store.getFrontier(),
      anchor,
      originalOffset: offset,
      resolvedOffset: offset,
      proposedText: '',
      reason: params.reason,
      provenance: params.provenance,
      status: 'streaming',
      rebased: false,
    };
    this.records.set(record.id, record);
    this.emit();
    return cloneProposal(record) as InlineGhostProposal;
  }

  startInlinePatch(params: {
    blockId: BlockId;
    startOffset: number;
    endOffset: number;
    reason: string;
    provenance: ProposalProvenance;
  }): InlinePatchProposal {
    const text = this.store.getText(params.blockId);
    const start = Math.max(0, Math.min(text.length, params.startOffset));
    const end = Math.max(start, Math.min(text.length, params.endOffset));

    const record: InlinePatchProposal = {
      id: this.nextId('patch'),
      kind: 'inline_patch',
      targetBlockId: params.blockId,
      baseFrontier: this.store.getFrontier(),
      startAnchor: this.store.createAnchor(params.blockId, start, 1),
      endAnchor: this.store.createAnchor(params.blockId, end, -1),
      originalStart: start,
      originalEnd: end,
      originalSlice: text.slice(start, end),
      resolvedStart: start,
      resolvedEnd: end,
      currentSliceAtResolved: text.slice(start, end),
      proposedText: '',
      reason: params.reason,
      provenance: params.provenance,
      status: 'streaming',
      rebased: false,
    };
    this.records.set(record.id, record);
    this.emit();
    return cloneProposal(record) as InlinePatchProposal;
  }

  startBlockPatch(params: {
    op: 'replace' | 'insert_after' | 'delete';
    targetBlockId: BlockId;
    blocks: ProposedBlockInput[];
    reason: string;
    provenance: ProposalProvenance;
  }): BlockPatchProposal {
    const target = this.store.getBlock(params.targetBlockId);
    if (!target) throw new Error(`Target block not found: ${params.targetBlockId}`);

    const record: BlockPatchProposal = {
      id: this.nextId('bpatch'),
      kind: 'block_patch',
      op: params.op,
      targetBlockId: target.id,
      baseFrontier: this.store.getFrontier(),
      originalText: target.text,
      currentText: target.text,
      blocks: params.blocks.map((b) => ({ ...b })),
      reason: params.reason,
      provenance: params.provenance,
      status: 'streaming',
      rebased: false,
    };
    this.records.set(record.id, record);
    this.emit();
    return cloneProposal(record) as BlockPatchProposal;
  }

  appendChunk(id: string, chunk: string): Proposal {
    const rec = this.requireRecord(id);
    if (rec.status !== 'streaming') {
      throw new Error(`Cannot append to proposal ${id} in status ${rec.status}`);
    }
    if (rec.kind === 'block_patch') {
      if (rec.blocks.length === 0) {
        rec.blocks.push({ text: chunk });
      } else {
        rec.blocks[rec.blocks.length - 1]!.text += chunk;
      }
    } else {
      rec.proposedText += chunk;
    }
    this.emit();
    return cloneProposal(rec);
  }

  updateBlockPatchBlocks(id: string, blocks: ProposedBlockInput[]): Proposal {
    const rec = this.requireRecord(id);
    if (rec.kind !== 'block_patch') {
      throw new Error(`Proposal ${id} is not a block_patch`);
    }
    if (rec.status !== 'streaming') {
      throw new Error(`Cannot update proposal ${id} in status ${rec.status}`);
    }
    rec.blocks = blocks.map((b) => ({ ...b }));
    this.emit();
    return cloneProposal(rec);
  }

  private recompute(rec: Proposal): void {
    if (rec.kind === 'inline_ghost') {
      const resolved = this.store.resolveAnchor(rec.anchor);
      if (!resolved) {
        rec.status = 'conflict';
        return;
      }
      const len = this.store.getText(rec.targetBlockId).length;
      rec.resolvedOffset = Math.max(0, Math.min(len, resolved.offset));
      rec.rebased = rec.resolvedOffset !== rec.originalOffset;
      rec.status = 'ready';
      return;
    }

    if (rec.kind === 'inline_patch') {
      const block = this.store.getBlock(rec.targetBlockId);
      const startRes = this.store.resolveAnchor(rec.startAnchor);
      const endRes = this.store.resolveAnchor(rec.endAnchor);
      if (!block || !startRes || !endRes) {
        rec.status = 'conflict';
        return;
      }
      const rs = Math.max(0, Math.min(block.length, startRes.offset));
      const re = Math.max(rs, Math.min(block.length, endRes.offset));
      const slice = block.text.slice(rs, re);
      rec.resolvedStart = rs;
      rec.resolvedEnd = re;
      rec.currentSliceAtResolved = slice;
      rec.rebased = rs !== rec.originalStart || re !== rec.originalEnd;
      rec.status = slice === rec.originalSlice ? 'ready' : 'conflict';
      return;
    }

    // block_patch
    const block = this.store.getBlock(rec.targetBlockId);
    if (!block) {
      rec.currentText = '';
      rec.status = 'conflict';
      return;
    }
    rec.currentText = block.text;
    if (rec.op === 'insert_after') {
      rec.status = 'ready';
      rec.rebased = block.text !== rec.originalText;
    } else {
      rec.status = block.text === rec.originalText ? 'ready' : 'conflict';
    }
  }

  finishStreaming(id: string): Proposal {
    const rec = this.requireRecord(id);
    if (rec.status !== 'streaming') {
      throw new Error(`Proposal ${id} is not streaming (status: ${rec.status})`);
    }
    this.recompute(rec);
    this.emit();
    return cloneProposal(rec);
  }

  refreshAll(): void {
    let changed = false;
    for (const rec of this.records.values()) {
      if (rec.status === 'ready' || rec.status === 'conflict') {
        const prev = JSON.stringify({
          status: rec.status,
          rebased: rec.rebased,
        });
        this.recompute(rec);
        const next = JSON.stringify({
          status: rec.status,
          rebased: rec.rebased,
        });
        if (prev !== next) changed = true;
      }
    }
    if (changed) this.emit();
  }

  accept(id: string, options?: { force?: boolean }): Proposal {
    const rec = this.requireRecord(id);
    if (rec.status === 'accepted' || rec.status === 'rejected') {
      throw new Error(`Cannot accept proposal ${id} in status ${rec.status}`);
    }
    this.recompute(rec);
    if (rec.status === 'conflict' && !options?.force) {
      this.emit();
      throw new ProposalConflictError(id);
    }

    const origin = `ai-accept:${rec.id}`;
    if (rec.kind === 'inline_ghost') {
      if (rec.proposedText.length > 0) {
        this.store.insertText(rec.targetBlockId, rec.resolvedOffset, rec.proposedText, true, origin);
      }
    } else if (rec.kind === 'inline_patch') {
      this.store.replaceRange(
        rec.targetBlockId,
        rec.resolvedStart,
        rec.resolvedEnd,
        rec.proposedText,
        true,
        origin,
      );
    } else {
      const target = this.store.getBlock(rec.targetBlockId);
      if (!target) throw new Error(`Target block no longer exists: ${rec.targetBlockId}`);

      if (rec.op === 'delete') {
        this.store.deleteBlock(target.id, true, origin);
      } else if (rec.op === 'insert_after') {
        let insertIdx = target.index + 1;
        for (const blk of rec.blocks) {
          this.store.createBlock(blk.text, {
            type: blk.type ?? 'paragraph',
            attrs: blk.attrs,
            parentId: target.parentId,
            index: insertIdx++,
            provenance: blk.provenance ?? {
              author: 'ai',
              proposalId: rec.id,
              sources: rec.provenance.citations,
              promptSummary: rec.provenance.promptSummary,
            },
            commit: false,
            origin,
          });
        }
        this.store.commit(origin);
      } else {
        // replace: replace target block with first item, insert remaining items right after, single commit
        const first = rec.blocks[0];
        if (!first) {
          this.store.deleteBlock(target.id, true, origin);
        } else {
          this.store.replaceRange(target.id, 0, target.length, first.text, false, origin);
          if (first.type !== undefined) {
            this.store.setBlockType(target.id, first.type, first.attrs ?? target.attrs, false, origin);
          }
          this.store.setBlockProvenance(
            target.id,
            first.provenance ?? {
              author: 'ai',
              proposalId: rec.id,
              sources: rec.provenance.citations,
              promptSummary: rec.provenance.promptSummary,
            },
            false,
            origin,
          );
          let insertIdx = target.index + 1;
          for (let i = 1; i < rec.blocks.length; i++) {
            const extra = rec.blocks[i]!;
            this.store.createBlock(extra.text, {
              type: extra.type ?? 'paragraph',
              attrs: extra.attrs,
              parentId: target.parentId,
              index: insertIdx++,
              provenance: extra.provenance ?? {
                author: 'ai',
                proposalId: rec.id,
                sources: rec.provenance.citations,
                promptSummary: rec.provenance.promptSummary,
              },
              commit: false,
              origin,
            });
          }
          this.store.commit(origin);
        }
      }
    }

    rec.status = 'accepted';
    this.emit();
    return cloneProposal(rec);
  }

  reject(id: string): Proposal {
    const rec = this.requireRecord(id);
    if (rec.status === 'accepted') {
      throw new Error(`Cannot reject already accepted proposal ${id}`);
    }
    rec.status = 'rejected';
    this.emit();
    return cloneProposal(rec);
  }

  acceptAllReady(): number {
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.status === 'ready') {
        this.recompute(rec);
        if (rec.status === 'ready') {
          this.accept(rec.id);
          count++;
        }
      }
    }
    return count;
  }

  rejectAll(): number {
    let count = 0;
    for (const rec of this.records.values()) {
      if (rec.status === 'streaming' || rec.status === 'ready' || rec.status === 'conflict') {
        rec.status = 'rejected';
        count++;
      }
    }
    if (count > 0) this.emit();
    return count;
  }

  get(id: string): Proposal | undefined {
    const rec = this.records.get(id);
    return rec ? cloneProposal(rec) : undefined;
  }

  list(): Proposal[] {
    return Array.from(this.records.values()).map(cloneProposal);
  }

  clearSettled(): void {
    let removed = false;
    for (const [id, rec] of this.records) {
      if (rec.status === 'accepted' || rec.status === 'rejected') {
        this.records.delete(id);
        removed = true;
      }
    }
    if (removed) this.emit();
  }
}
