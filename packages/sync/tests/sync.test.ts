import { LoroCadratStore, LoroPresenceStore } from '@cadrat/crdt-loro';
import { describe, expect, it } from 'vitest';
import {
  CadratSyncSession,
  MemorySyncHub,
  WebSocketSyncTransport,
  type WebSocketLike,
} from '../src/index.js';

describe('@cadrat/sync', () => {
  it('syncs 3 peers in real time, catches up late joiners, and converges after partition heal', () => {
    const hub = new MemorySyncHub();
    const roomId = 'room-alpha';

    const storeA = new LoroCadratStore({ peerId: 1n });
    const storeB = new LoroCadratStore({ peerId: 2n });
    const presenceA = new LoroPresenceStore('peer-a');
    const presenceB = new LoroPresenceStore('peer-b');

    const sessA = new CadratSyncSession({
      store: storeA,
      presence: presenceA,
      transport: hub.createTransport(roomId, 'peer-a'),
      roomId,
      peerId: 'peer-a',
    });
    const sessB = new CadratSyncSession({
      store: storeB,
      presence: presenceB,
      transport: hub.createTransport(roomId, 'peer-b'),
      roomId,
      peerId: 'peer-b',
    });

    sessA.start();
    sessB.start();

    const b1 = storeA.createBlock('雨夜古庙');
    expect(storeB.getText(b1)).toBe('雨夜古庙');

    presenceA.setLocalPresence({
      name: '林渊',
      color: '#2563eb',
      blockId: b1,
      anchorOffset: 0,
      focusOffset: 2,
    });
    expect(presenceB.getRemotePresences()).toHaveLength(1);
    expect(presenceB.getRemotePresences()[0]?.name).toBe('林渊');

    // Late joiner catches up via hello -> snapshot automatically
    const storeC = new LoroCadratStore({ peerId: 3n });
    const sessC = new CadratSyncSession({
      store: storeC,
      transport: hub.createTransport(roomId, 'peer-c'),
      roomId,
      peerId: 'peer-c',
    });
    sessC.start();
    expect(storeC.getText(b1)).toBe('雨夜古庙');

    // Partition peer B offline, make concurrent edits, then heal
    hub.setPartitioned('peer-b', true);
    storeA.insertText(b1, 0, '【A】');
    storeB.insertText(b1, storeB.getText(b1).length, '【B】');
    expect(storeB.getText(b1)).toBe('雨夜古庙【B】');
    expect(storeA.getText(b1)).toBe('【A】雨夜古庙');

    hub.setPartitioned('peer-b', false);
    // Reconnected hello triggers snapshot anti-entropy from A/C -> B, and B broadcasts snapshot
    sessB.broadcastSnapshot();
    const expected = storeA.getText(b1);
    expect(storeB.getText(b1)).toBe(expected);
    expect(storeC.getText(b1)).toBe(expected);
    expect(expected).toContain('【A】');
    expect(expected).toContain('【B】');

    sessA.destroy();
    sessB.destroy();
    sessC.destroy();
    presenceA.destroy();
    presenceB.destroy();
  });

  it('queues outbound frames while disconnected and flushes on WebSocket reconnect', async () => {
    const sockets: MockSocket[] = [];
    class MockSocket implements WebSocketLike {
      readyState = 0;
      sent: string[] = [];
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: ((e: { data: unknown }) => void) | null = null;
      send(data: string): void {
        this.sent.push(data);
      }
      close(): void {
        this.readyState = 3;
      }
      open(): void {
        this.readyState = 1;
        this.onopen?.();
      }
      drop(): void {
        this.readyState = 3;
        this.onclose?.();
      }
    }

    const transport = new WebSocketSyncTransport({
      url: 'wss://sync.example.test/room',
      baseDelayMs: 10,
      maxDelayMs: 20,
      createWebSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
    });

    transport.connect();
    transport.send({ type: 'update', roomId: 'r1', senderId: 'p1', payloadBase64: 'AQID' });
    expect(transport.getQueuedCount()).toBe(1);

    sockets[0]!.open();
    expect(transport.getQueuedCount()).toBe(0);
    expect(sockets[0]!.sent).toHaveLength(1);

    sockets[0]!.drop();
    transport.send({ type: 'update', roomId: 'r1', senderId: 'p1', payloadBase64: 'BAUG' });
    expect(transport.getQueuedCount()).toBe(1);

    await new Promise((r) => setTimeout(r, 30));
    expect(sockets.length).toBeGreaterThanOrEqual(2);
    sockets[1]!.open();
    expect(transport.getQueuedCount()).toBe(0);
    expect(sockets[1]!.sent).toHaveLength(1);

    transport.disconnect();
  });
});
