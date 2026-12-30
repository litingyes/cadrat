import type { SyncConnectionStatus, SyncEnvelope, SyncTransport } from './types.js';

interface BroadcastChannelLike {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

type BroadcastChannelCtor = new (name: string) => BroadcastChannelLike;

function getBroadcastChannelCtor(): BroadcastChannelCtor | null {
  const ctor = (globalThis as unknown as { BroadcastChannel?: BroadcastChannelCtor })
    .BroadcastChannel;
  return typeof ctor === 'function' ? ctor : null;
}

/**
 * Multi-tab, zero-server CRDT sync transport over the standard BroadcastChannel API.
 * Gracefully degrades to disconnected no-op when BroadcastChannel is unavailable.
 */
export class BroadcastChannelSyncTransport implements SyncTransport {
  private channel: BroadcastChannelLike | null = null;
  private status: SyncConnectionStatus = 'disconnected';
  private readonly messageHandlers = new Set<(env: SyncEnvelope) => void>();
  private readonly statusHandlers = new Set<(status: SyncConnectionStatus) => void>();

  constructor(private readonly channelName: string) {}

  private setStatus(status: SyncConnectionStatus): void {
    this.status = status;
    for (const fn of this.statusHandlers) fn(status);
  }

  connect(): void {
    if (this.channel) return;
    const Ctor = getBroadcastChannelCtor();
    if (!Ctor) {
      this.setStatus('disconnected');
      return;
    }
    const ch = new Ctor(this.channelName);
    ch.onmessage = (event) => {
      const env = event?.data as SyncEnvelope | undefined;
      if (!env || typeof env !== 'object' || typeof env.type !== 'string') return;
      for (const fn of this.messageHandlers) fn(env);
    };
    this.channel = ch;
    this.setStatus('connected');
  }

  disconnect(): void {
    if (!this.channel) return;
    this.channel.onmessage = null;
    this.channel.close();
    this.channel = null;
    this.setStatus('disconnected');
  }

  send(envelope: SyncEnvelope): void {
    this.channel?.postMessage(envelope);
  }

  onMessage(handler: (env: SyncEnvelope) => void): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: (status: SyncConnectionStatus) => void): () => void {
    this.statusHandlers.add(handler);
    handler(this.status);
    return () => this.statusHandlers.delete(handler);
  }
}
