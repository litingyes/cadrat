import type { CadratStore } from '@cadrat/core';
import type { LoroPresenceStore } from '@cadrat/crdt-loro';
import { base64ToBytes, bytesToBase64 } from './base64.js';
import type { SyncConnectionStatus, SyncEnvelope, SyncTransport } from './types.js';

export interface CadratSyncSessionOptions {
  store: CadratStore;
  presence?: LoroPresenceStore;
  transport: SyncTransport;
  roomId: string;
  peerId: string;
}

export class CadratSyncSession {
  private readonly store: CadratStore;
  private readonly presence?: LoroPresenceStore;
  private readonly transport: SyncTransport;
  readonly roomId: string;
  readonly peerId: string;

  private seq = 0;
  private started = false;
  private status: SyncConnectionStatus = 'disconnected';
  private unsubTransport: (() => void) | null = null;
  private unsubStatus: (() => void) | null = null;
  private unsubLocalUpdates: (() => void) | null = null;
  private unsubPresenceLocal: (() => void) | null = null;
  private readonly statusListeners = new Set<(status: SyncConnectionStatus) => void>();

  constructor(options: CadratSyncSessionOptions) {
    this.store = options.store;
    this.presence = options.presence;
    this.transport = options.transport;
    this.roomId = options.roomId;
    this.peerId = options.peerId;
  }

  private setStatus(status: SyncConnectionStatus): void {
    this.status = status;
    for (const fn of this.statusListeners) fn(status);
  }

  getStatus(): SyncConnectionStatus {
    return this.status;
  }

  onStatusChange(listener: (status: SyncConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.status);
    return () => this.statusListeners.delete(listener);
  }

  start(): void {
    if (this.started) return;
    this.started = true;

    this.unsubStatus =
      this.transport.onStatusChange?.((status) => {
        const prev = this.status;
        this.setStatus(status);
        // Re-announce hello AND push local snapshot after reconnecting so missed offline ops converge both ways.
        if (status === 'connected' && prev === 'disconnected') {
          this.sendHello();
          this.broadcastSnapshot();
        }
      }) ?? null;

    this.unsubTransport = this.transport.onMessage((env) => {
      if (env.roomId !== this.roomId || env.senderId === this.peerId) return;
      this.handleEnvelope(env);
    });

    if (this.store.subscribeLocalUpdates) {
      this.unsubLocalUpdates = this.store.subscribeLocalUpdates((bytes) => {
        if (bytes.byteLength === 0) return;
        this.transport.send({
          type: 'update',
          roomId: this.roomId,
          senderId: this.peerId,
          payloadBase64: bytesToBase64(bytes),
          seq: ++this.seq,
        });
      });
    }

    if (this.presence) {
      this.unsubPresenceLocal = this.presence.subscribeLocalUpdates((bytes) => {
        if (bytes.byteLength === 0) return;
        this.transport.send({
          type: 'presence',
          roomId: this.roomId,
          senderId: this.peerId,
          payloadBase64: bytesToBase64(bytes),
          seq: ++this.seq,
        });
      });
    }

    this.transport.connect();
    if (!this.unsubStatus) {
      this.setStatus('connected');
      this.sendHello();
    }
  }

  private sendHello(): void {
    this.transport.send({
      type: 'hello',
      roomId: this.roomId,
      senderId: this.peerId,
      seq: ++this.seq,
    });
  }

  private handleEnvelope(env: SyncEnvelope): void {
    if (env.type === 'hello') {
      const snap = this.store.exportSnapshot();
      this.transport.send({
        type: 'snapshot',
        roomId: this.roomId,
        senderId: this.peerId,
        payloadBase64: bytesToBase64(snap),
        seq: ++this.seq,
      });
      if (this.presence) {
        const pBytes = this.presence.encodeAll();
        if (pBytes.byteLength > 0) {
          this.transport.send({
            type: 'presence',
            roomId: this.roomId,
            senderId: this.peerId,
            payloadBase64: bytesToBase64(pBytes),
            seq: ++this.seq,
          });
        }
      }
      return;
    }

    if (!env.payloadBase64) return;
    const bytes = base64ToBytes(env.payloadBase64);
    if (bytes.byteLength === 0) return;

    if (env.type === 'snapshot' || env.type === 'update') {
      this.store.importUpdate(bytes);
    } else if (env.type === 'presence' && this.presence) {
      this.presence.apply(bytes);
    }
  }

  broadcastSnapshot(): void {
    const snap = this.store.exportSnapshot();
    this.transport.send({
      type: 'snapshot',
      roomId: this.roomId,
      senderId: this.peerId,
      payloadBase64: bytesToBase64(snap),
      seq: ++this.seq,
    });
  }

  broadcastPresence(): void {
    if (!this.presence) return;
    const bytes = this.presence.encodeAll();
    if (bytes.byteLength === 0) return;
    this.transport.send({
      type: 'presence',
      roomId: this.roomId,
      senderId: this.peerId,
      payloadBase64: bytesToBase64(bytes),
      seq: ++this.seq,
    });
  }

  destroy(): void {
    if (!this.started) return;
    this.started = false;
    this.unsubTransport?.();
    this.unsubTransport = null;
    this.unsubStatus?.();
    this.unsubStatus = null;
    this.unsubLocalUpdates?.();
    this.unsubLocalUpdates = null;
    this.unsubPresenceLocal?.();
    this.unsubPresenceLocal = null;
    this.transport.disconnect();
    this.statusListeners.clear();
  }
}
