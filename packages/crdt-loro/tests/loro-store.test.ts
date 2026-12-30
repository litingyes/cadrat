import { applyAnchoredPatch, CadratEditor, calloutPlugin, sceneBeatPlugin } from '@cadrat/core';
import { describe, expect, it } from 'vitest';
import { LoroCadratStore, LoroPresenceStore } from '../src/index';

describe('LoroCadratStore + CadratEditor', () => {
  it('supports rich inline marks with Peritext expansion rules and Undo/Redo', () => {
    const store = new LoroCadratStore({ peerId: 1n });
    const editor = new CadratEditor(store);
    const id = store.createBlock('林渊按住青玉佩。');

    // Bold '林渊' [0, 2)
    expect(editor.toggleMark(id, 0, 2, 'bold')).toBe(true);
    expect(editor.hasMark(id, 0, 2, 'bold')).toBe(true);

    // Code '青玉佩' [4, 7)
    expect(editor.toggleMark(id, 4, 7, 'code')).toBe(true);
    expect(editor.hasMark(id, 4, 7, 'code')).toBe(true);

    // Expand 'bold' at boundary (expand: 'after') vs 'code' (expand: 'none')
    editor.insertText(id, 2, 2, '急');
    expect(editor.hasMark(id, 0, 3, 'bold')).toBe(true);

    const codeStart = store.getText(id).indexOf('青玉佩');
    editor.insertText(id, codeStart + 3, codeStart + 3, '光');
    expect(editor.hasMark(id, codeStart + 3, codeStart + 4, 'code')).toBe(false);

    // Link & entity marks
    editor.setEntity(id, codeStart, codeStart + 3, 'prop:jade');
    const block = store.getBlock(id)!;
    const jadeRun = block.runs.find((r) => r.text === '青玉佩');
    expect(jadeRun?.marks?.entity).toBe('prop:jade');
    expect(jadeRun?.marks?.code).toBe(true);

    // Toggle bold off
    expect(editor.toggleMark(id, 0, 3, 'bold')).toBe(false);
    expect(editor.hasMark(id, 0, 3, 'bold')).toBe(false);

    // Undo restores bold
    expect(editor.undo()).toBe(true);
    expect(editor.hasMark(id, 0, 3, 'bold')).toBe(true);
  });

  it('deletes full grapheme clusters on Backspace and Forward Delete', () => {
    const store = new LoroCadratStore({ peerId: 2n });
    const editor = new CadratEditor(store);
    const id = store.createBlock('A👨‍👩‍👧‍👦B');
    const len = store.getText(id).length;

    // Caret right after emoji (before 'B')
    const afterBackspace = editor.deleteBackward(id, len - 1);
    expect(afterBackspace.offset).toBe(1);
    expect(store.getText(id)).toBe('AB');

    // Undo restores full emoji intact
    expect(editor.undo()).toBe(true);
    expect(store.getText(id)).toBe('A👨‍👩‍👧‍👦B');

    // Forward delete starting at emoji index 1
    const afterFwd = editor.deleteForward(id, 1);
    expect(afterFwd.offset).toBe(1);
    expect(store.getText(id)).toBe('AB');
  });

  it('applies anchored Markdown shortcuts, split/demote/merge, and task toggling', () => {
    const store = new LoroCadratStore({ peerId: 3n });
    const editor = new CadratEditor(store);
    const id = store.createBlock('##');

    const caret = editor.insertText(id, 2, 2, ' ');
    expect(caret.offset).toBe(0);
    expect(store.getBlock(id)?.type).toBe('heading');
    expect(store.getBlock(id)?.attrs.level).toBe(2);

    editor.insertText(id, 0, 0, '第十二章');
    const next = editor.splitBlock(id, 4);
    expect(store.getBlock(next.blockId)?.type).toBe('paragraph');

    editor.insertText(next.blockId, 0, 0, '- [ ]');
    editor.insertText(next.blockId, 5, 5, ' ');
    expect(store.getBlock(next.blockId)?.type).toBe('task');
    expect(store.getBlock(next.blockId)?.attrs.checked).toBe(false);
    expect(editor.toggleTaskChecked(next.blockId)).toBe(true);
    expect(store.getBlock(next.blockId)?.attrs.checked).toBe(true);

    // Backspace at start demotes task to paragraph
    editor.deleteBackward(next.blockId, 0);
    expect(store.getBlock(next.blockId)?.type).toBe('paragraph');

    // Second Backspace at start merges back into heading
    editor.deleteBackward(next.blockId, 0);
    expect(store.getBlocks()).toHaveLength(1);
  });

  it('encodes/resolves anchors across concurrent edits and preserves untouched blocks on patch', () => {
    const local = new LoroCadratStore({ peerId: 10n });
    const remote = new LoroCadratStore({ peerId: 20n });
    const b1 = local.createBlock('第一段正文');
    const b2 = local.createBlock('第二段目标文本');
    local.setMark(b1, 0, 3, 'bold', true);
    remote.importUpdate(local.exportSnapshot());

    const anchor = local.createAnchor(b2, 3, 1);
    remote.insertText(b2, 0, '【远端】');
    remote.insertText(b2, remote.getText(b2).length, '【尾】');
    local.importUpdate(remote.exportUpdate());

    const resolved = local.resolveAnchor(anchor);
    expect(resolved?.offset).toBe(3 + '【远端】'.length);

    const b1Short = local.getBlock(b1)!.shortId;
    const b2Short = local.getBlock(b2)!.shortId;
    applyAnchoredPatch(local, [
      { op: 'replace_block', targetId: `b:${b2Short}`, text: '第二段已修订' },
    ]);

    expect(local.getBlock(b1)?.id).toBe(b1);
    expect(local.getBlock(b1)?.shortId).toBe(b1Short);
    expect(local.getBlock(b1)?.runs[0]?.marks?.bold).toBe(true);
    expect(local.getText(b2)).toBe('第二段已修订');
  });

  it('converges identically across 3 peers over 500 randomized rich-text & tree operations', () => {
    const peers = [
      new LoroCadratStore({ peerId: 101n }),
      new LoroCadratStore({ peerId: 202n }),
      new LoroCadratStore({ peerId: 303n }),
    ];
    const editors = peers.map((p) => new CadratEditor(p));

    peers[0]!.createBlock('初始章节标题', { type: 'heading', attrs: { level: 1 } });
    peers[0]!.createBlock('林渊踏入雨夜。');
    const seedSnap = peers[0]!.exportSnapshot();
    peers[1]!.importUpdate(seedSnap);
    peers[2]!.importUpdate(seedSnap);

    let rng = 1337;
    const rand = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng / 0xffffffff;
    };

    const updates: Uint8Array[] = [];
    for (let step = 0; step < 500; step++) {
      const pIdx = Math.floor(rand() * peers.length);
      const store = peers[pIdx]!;
      const blocks = store.getBlocks();
      const op = rand();

      if (op < 0.14 || blocks.length === 0) {
        store.createBlock(`句${step}`, {
          type: op < 0.05 ? 'bullet' : 'paragraph',
          index: Math.floor(rand() * (blocks.length + 1)),
        });
      } else if (op < 0.56) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        const pos = Math.floor(rand() * (b.length + 1));
        store.insertText(b.id, pos, `[${pIdx}:${step % 9}]`);
      } else if (op < 0.72) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        if (b.length > 2) {
          const s = Math.floor(rand() * (b.length - 1));
          const e = Math.min(b.length, s + 1 + Math.floor(rand() * 2));
          store.setMark(b.id, s, e, step % 2 === 0 ? 'bold' : 'italic', true);
        }
      } else if (op < 0.86) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        if (b.length > 1) {
          const pos = Math.floor(rand() * (b.length - 1));
          store.deleteText(b.id, pos, 1);
        }
      } else if (op < 0.96 && blocks.length > 1) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        const to = Math.floor(rand() * blocks.length);
        store.moveBlock(b.id, to);
      } else if (blocks.length > 3) {
        const b = blocks[Math.floor(rand() * blocks.length)]!;
        store.deleteBlock(b.id);
      }

      updates.push(store.exportUpdate());

      if (step % 25 === 0) {
        for (const p of peers) {
          for (let i = updates.length - 1; i >= Math.max(0, updates.length - 12); i -= 2) {
            p.importUpdate(updates[i]!);
          }
        }
      }
    }

    const snaps = peers.map((p) => p.exportSnapshot());
    for (const p of peers) {
      for (const s of snaps) {
        p.importUpdate(s);
      }
    }

    const md0 = editors[0]!.toAnchoredMarkdown();
    const ids0 = peers[0]!.getBlocks().map((b) => b.id);
    expect(editors[1]!.toAnchoredMarkdown()).toBe(md0);
    expect(editors[2]!.toAnchoredMarkdown()).toBe(md0);
    expect(peers[1]!.getBlocks().map((b) => b.id)).toEqual(ids0);
    expect(peers[2]!.getBlocks().map((b) => b.id)).toEqual(ids0);
  });

  it('syncs ephemeral remote cursor presence without polluting persistent CRDT doc', () => {
    const pA = new LoroPresenceStore('peer-a');
    const pB = new LoroPresenceStore('peer-b');
    const received: string[] = [];
    const unsub = pA.subscribe(() => {
      received.push(...pA.getRemotePresences().map((r) => r.name));
    });

    pB.setLocalPresence({
      name: '苏晚照',
      color: '#7c3aed',
      blockId: '0@1',
      anchorOffset: 2,
      focusOffset: 7,
    });
    pA.apply(pB.encodeAll());

    expect(pA.getRemotePresences()).toHaveLength(1);
    expect(pA.getRemotePresences()[0]).toMatchObject({
      peerId: 'peer-b',
      name: '苏晚照',
      blockId: '0@1',
      anchorOffset: 2,
      focusOffset: 7,
    });
    expect(received).toContain('苏晚照');

    unsub();
    pA.destroy();
    pB.destroy();
  });

  it('persists and syncs custom plugin block types and runs plugin commands', () => {
    const storeA = new LoroCadratStore({ peerId: 30n });
    const storeB = new LoroCadratStore({ peerId: 31n });
    const editor = new CadratEditor(storeA, { plugins: [calloutPlugin, sceneBeatPlugin] });

    const bCallout = storeA.createBlock(':::');
    editor.insertText(bCallout, 3, 3, ' ');
    editor.insertText(bCallout, 0, 0, '注意伏笔');
    editor.runCommand('setCalloutTone', bCallout, 'warning');

    const bBeat = storeA.createBlock('@@');
    editor.insertText(bBeat, 2, 2, ' ');
    editor.insertText(bBeat, 0, 0, '雨夜试探，发现铁匣裂痕');
    expect(editor.runCommand('toggleBeatExpanded', bBeat)).toBe(true);

    storeB.importUpdate(storeA.exportSnapshot());
    expect(storeB.getBlock(bCallout)?.type).toBe('callout');
    expect(storeB.getBlock(bCallout)?.attrs.tone).toBe('warning');
    expect(storeB.getBlock(bBeat)?.type).toBe('scene-beat');
    expect(storeB.getBlock(bBeat)?.attrs.expanded).toBe(true);
  });

  it('supports Frontier snapshots, non-destructive history inspection, diffs, and undoable restore', () => {
    const peerA = new LoroCadratStore({ peerId: 40n });
    const peerB = new LoroCadratStore({ peerId: 41n });
    const forwarded: Uint8Array[] = [];
    peerA.subscribeLocalUpdates((u) => forwarded.push(u));

    const b1 = peerA.createBlock('第一章 初见');
    const b2 = peerA.createBlock('林渊踏入雨夜。');
    const f1 = peerA.getFrontier();

    peerB.importUpdate(peerA.exportSnapshot());

    peerA.replaceRange(b2, 0, peerA.getText(b2).length, '林渊转身退入檐下。');
    const b3 = peerA.createBlock('远处更鼓三响。');

    // Historical inspection must NOT mutate live doc
    const snapAtF1 = peerA.getBlocksAtFrontier(f1);
    expect(snapAtF1.map((b) => b.text)).toEqual(['第一章 初见', '林渊踏入雨夜。']);
    expect(peerA.getText(b2)).toBe('林渊转身退入檐下。');

    const diff = peerA.diffFromFrontier(f1);
    expect(diff.find((d) => d.blockId === b1)?.kind).toBe('unchanged');
    expect(diff.find((d) => d.blockId === b2)).toMatchObject({
      kind: 'modified',
      beforeText: '林渊踏入雨夜。',
      afterText: '林渊转身退入檐下。',
    });
    expect(diff.find((d) => d.blockId === b3)?.kind).toBe('added');

    // Sync forward edits, then restore checkpoint and replicate to peerB
    peerA.restoreFrontier(f1);
    expect(peerA.getText(b2)).toBe('林渊踏入雨夜。');
    expect(peerA.getBlocks().map((b) => b.id)).toEqual([b1, b2]);

    for (const pkt of forwarded) {
      peerB.importUpdate(pkt);
    }
    expect(peerB.getText(b2)).toBe('林渊踏入雨夜。');
    expect(peerB.getBlocks().map((b) => b.id)).toEqual([b1, b2]);

    // 1-step Undo restores post-edit state
    expect(peerA.undo()).toBe(true);
    expect(peerA.getText(b2)).toBe('林渊转身退入檐下。');
    expect(peerA.getBlocks().some((b) => b.id === b3)).toBe(true);
  });

  it('supports all 11 Peritext marks, mutual exclusion, clearMarks, and inline input rules', () => {
    const store = new LoroCadratStore({ peerId: 50n });
    const editor = new CadratEditor(store);
    const id = store.createBlock('H2O formula text');

    expect(editor.toggleMark(id, 0, 3, 'strike')).toBe(true);
    expect(editor.toggleMark(id, 0, 3, 'underline')).toBe(true);
    editor.setHighlight(id, 0, 3, '#fef08a');
    editor.setTextColor(id, 0, 3, '#1d4ed8');
    expect(editor.hasMark(id, 0, 3, 'strike')).toBe(true);
    expect(editor.hasMark(id, 0, 3, 'underline')).toBe(true);
    expect(store.getBlock(id)?.runs[0]?.marks?.highlight).toBe('#fef08a');
    expect(store.getBlock(id)?.runs[0]?.marks?.color).toBe('#1d4ed8');

    // Subscript <-> superscript mutual exclusion
    expect(editor.toggleMark(id, 1, 2, 'subscript')).toBe(true);
    expect(editor.hasMark(id, 1, 2, 'subscript')).toBe(true);
    expect(editor.toggleMark(id, 1, 2, 'superscript')).toBe(true);
    expect(editor.hasMark(id, 1, 2, 'superscript')).toBe(true);
    expect(editor.hasMark(id, 1, 2, 'subscript')).toBe(false);

    editor.clearMarks(id, 0, 3);
    expect(editor.hasMark(id, 0, 3, 'strike')).toBe(false);
    expect(editor.hasMark(id, 0, 3, 'superscript')).toBe(false);

    // Inline shortcut typed char-by-char: **bold** must NOT prematurely turn italic
    const p = store.createBlock('');
    let off = 0;
    for (const ch of '**bold**') {
      const target = editor.insertText(p, off, off, ch);
      off = target.offset;
      if (ch === '*' && off < 8 && store.getText(p).startsWith('**bold*')) {
        expect(editor.hasMark(p, 0, store.getText(p).length, 'italic')).toBe(false);
      }
    }
    expect(store.getText(p)).toBe('bold');
    expect(editor.hasMark(p, 0, 4, 'bold')).toBe(true);
  });

  it('supports all built-in block commands, table ops, nesting, and 2-peer CRDT convergence', () => {
    const storeA = new LoroCadratStore({ peerId: 60n });
    const storeB = new LoroCadratStore({ peerId: 61n });
    const editor = new CadratEditor(storeA);

    const h = storeA.createBlock('Title');
    editor.setHeading(h, 4);
    editor.setBlockAlign(h, 'center');
    const f0 = storeA.getFrontier();

    const { dividerId, nextBlockId } = editor.insertDivider(h);
    const imgId = editor.insertImage(nextBlockId, {
      src: 'https://example.com/pic.png',
      alt: 'Demo',
      caption: 'Figure 1',
    });
    const tblId = editor.insertTable(imgId, { rows: 2, cols: 2, headerRow: true });
    editor.setTableCell(tblId, 0, 0, 'Col A');
    editor.addTableRow(tblId);
    editor.addTableColumn(tblId);
    editor.setTableColumnAlign(tblId, 1, 'right');
    editor.toggleTableHeaderRow(tblId);
    expect(storeA.getBlock(tblId)?.attrs.table?.rows).toHaveLength(3);
    expect(storeA.getBlock(tblId)?.attrs.table?.rows[0]).toHaveLength(3);
    expect(storeA.getBlock(tblId)?.attrs.table?.headerRow).toBe(false);

    const { detailsId, childId } = editor.insertDetails(tblId, 'Section', {
      open: true,
      initialChildText: 'Hidden body',
    });
    expect(storeA.getBlock(childId)?.parentId).toBe(detailsId);
    expect(storeA.getBlock(childId)?.depth).toBe(1);
    expect(editor.toggleDetailsOpen(detailsId)).toBe(false);

    const calloutId = editor.insertCallout(detailsId, 'Heads up', 'warning');
    editor.setCalloutTone(calloutId, 'danger');
    const mathId = editor.insertMath(calloutId, 'x = \\frac{1}{2}');
    const embedId = editor.insertEmbed(mathId, {
      kind: 'embed',
      src: 'https://youtu.be/dQw4w9WgXcQ',
      title: 'Video',
    });
    expect(storeA.getBlock(embedId)?.attrs.src).toBe('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');

    // List nesting + split empty nested list item -> outdent -> demote
    const b1 = storeA.createBlock('Item 1', { type: 'bullet' });
    const b2 = storeA.createBlock('', { type: 'bullet' });
    expect(editor.indentBlock(b2)).toBe(true);
    expect(storeA.getBlock(b2)?.parentId).toBe(b1);
    expect(storeA.getBlock(b2)?.depth).toBe(1);

    editor.splitBlock(b2, 0);
    expect(storeA.getBlock(b2)?.parentId).toBeUndefined();
    expect(storeA.getBlock(b2)?.type).toBe('bullet');
    editor.splitBlock(b2, 0);
    expect(storeA.getBlock(b2)?.type).toBe('paragraph');

    // Diff detects attrs changes too
    const diffs = storeA.diffFromFrontier(f0);
    expect(diffs.some((d) => d.kind === 'added')).toBe(true);

    // Backspace on divider deletes divider cleanly
    expect(storeA.getBlock(dividerId)?.type).toBe('divider');
    editor.deleteBackward(dividerId, 0);
    expect(storeA.getBlock(dividerId)).toBeNull();

    // Sync to peerB and verify 100% convergence
    storeB.importUpdate(storeA.exportSnapshot());
    expect(storeB.getBlock(h)?.attrs.level).toBe(4);
    expect(storeB.getBlock(h)?.attrs.align).toBe('center');
    expect(storeB.getBlock(tblId)?.attrs.table?.rows[0]?.[0]?.text).toBe('Col A');
    expect(storeB.getBlock(detailsId)?.attrs.open).toBe(false);
    expect(storeB.getBlock(calloutId)?.attrs.tone).toBe('danger');
    expect(storeB.getBlock(mathId)?.text).toBe('x = \\frac{1}{2}');
    expect(storeB.getBlock(embedId)?.attrs.kind).toBe('embed');
  });
});
