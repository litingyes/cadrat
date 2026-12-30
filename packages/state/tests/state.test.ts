import { CadratEditor } from '@cadrat/core';
import { LoroCadratStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  ShadowStateBus,
  createFictionContinuityProjector,
  createShadowWorkerHandler,
  type WorkerTransport,
} from '../src/index';

describe('@cadrat/state', () => {
  it('flags injury contradictions, knowledge leaks, reminders, and anti-slop clichés', () => {
    const store = new LoroCadratStore({ peerId: 1n });
    const editor = new CadratEditor(store);
    store.createBlock('林渊按住左肩暗伤，骤然跃起挥剑，提及了顾沉舟的密令，眼中闪过一丝寒芒。');

    const bus = new ShadowStateBus(createFictionContinuityProjector());
    bus.bindToEditor(editor);

    const ruleIds = editor.getDiagnostics().map((d) => d.ruleId);
    expect(ruleIds).toContain('fiction/injury-reminder');
    expect(ruleIds).toContain('fiction/injury-contradiction');
    expect(ruleIds).toContain('fiction/knowledge-leak');
    expect(ruleIds).toContain('fiction/anti-slop');
  });

  it('extracts forward StateDiffProposals, updates canonical bible on Accept, and clears diagnostics', () => {
    const store = new LoroCadratStore({ peerId: 2n });
    const editor = new CadratEditor(store);
    const b1 = store.createBlock('他试着跃起挥剑，试探内息。');
    const b2 = store.createBlock('林渊调息三日，左肩暗伤终于痊愈。');
    store.createBlock('随后将青玉佩交给了苏晚照，并得知了顾沉舟的密令。');

    const bus = new ShadowStateBus(createFictionContinuityProjector());
    bus.bindToEditor(editor);

    expect(editor.getDiagnostics().some((d) => d.ruleId === 'fiction/injury-contradiction')).toBe(true);
    const pending = bus.getSnapshot().pendingDiffs;
    expect(pending.map((d) => d.field)).toEqual(expect.arrayContaining(['status', 'owner', 'knownSecrets']));

    // Rejecting owner diff keeps jade owned by 林渊
    const ownerDiff = pending.find((d) => d.field === 'owner')!;
    expect(bus.rejectStateDiff(ownerDiff.id)).toBe(true);
    expect(bus.getSnapshot().state.items.jade?.owner).toBe('林渊');

    // Accepting heal diff clears injury contradiction immediately
    const healDiff = pending.find((d) => d.field === 'status')!;
    expect(bus.acceptStateDiff(healDiff.id)).toBe(true);
    expect(bus.getSnapshot().state.characters.linyuan?.status).toBe('healthy');
    expect(editor.getDiagnostics().some((d) => d.ruleId === 'fiction/injury-contradiction')).toBe(false);

    // Unused variable guard
    expect(b1 && b2).toBeTruthy();
  });

  it('round-trips asynchronously over WorkerTransport without DOM globals', async () => {
    const projector = createFictionContinuityProjector();
    const handler = createShadowWorkerHandler(projector);
    const listeners = new Set<(msg: unknown) => void>();

    const mockTransport: WorkerTransport = {
      postMessage(msg) {
        queueMicrotask(() => {
          const response = handler(msg);
          if (response) {
            for (const fn of listeners) fn(response);
          }
        });
      },
      onMessage(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };

    const store = new LoroCadratStore({ peerId: 3n });
    const editor = new CadratEditor(store);
    store.createBlock('林渊跃起挥剑。');

    const bus = new ShadowStateBus(projector, mockTransport);
    bus.bindToEditor(editor);

    await new Promise((r) => setTimeout(r, 10));
    expect(editor.getDiagnostics().some((d) => d.ruleId === 'fiction/injury-contradiction')).toBe(true);
    bus.destroy();
  });

  it('emits quickFix proposals, flags item ownership contradictions, and resolves foreshadowings', () => {
    const store = new LoroCadratStore({ peerId: 4n });
    const editor = new CadratEditor(store);
    store.createBlock('林渊跃起挥剑，脱口说出顾沉舟的密令，眼中闪过一丝锋芒。');
    store.createBlock('随后将青玉佩交给了苏晚照，并查明斜痕来历。');
    store.createBlock('夜深时，林渊掏出青玉佩端详。');

    const bus = new ShadowStateBus(createFictionContinuityProjector());
    bus.bindToEditor(editor);

    const initialDiags = editor.getDiagnostics();
    expect(initialDiags.find((d) => d.ruleId === 'fiction/injury-contradiction')?.quickFix?.replacement).toBe(
      '强忍左肩剧痛，侧身格挡',
    );
    expect(initialDiags.find((d) => d.ruleId === 'fiction/knowledge-leak')?.quickFix?.replacement).toBe(
      '城南暗桩失联的消息',
    );
    expect(initialDiags.find((d) => d.ruleId === 'fiction/anti-slop')?.quickFix?.replacement).toBe(
      '目光骤然收紧，透出',
    );

    const pending = bus.getSnapshot().pendingDiffs;
    const ownerDiff = pending.find((d) => d.entityType === 'item' && d.field === 'owner')!;
    const scarDiff = pending.find((d) => d.entityType === 'foreshadowing' && d.field === 'foreshadowings')!;
    expect(ownerDiff).toBeTruthy();
    expect(scarDiff).toBeTruthy();

    expect(bus.acceptStateDiff(ownerDiff.id)).toBe(true);
    const ownerDiag = editor
      .getDiagnostics()
      .find((d) => d.ruleId === 'fiction/item-owner-contradiction');
    expect(ownerDiag?.quickFix?.replacement).toContain('苏晚照');

    expect(bus.acceptStateDiff(scarDiff.id)).toBe(true);
    expect(bus.getSnapshot().state.foreshadowings).toEqual([]);
  });
});
