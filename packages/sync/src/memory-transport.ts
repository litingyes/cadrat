import type { SyncConnectionStatus, SyncEnvelope, SyncTransport } from './types.js';

const hostTimers = globalThis as unknown as {
  setTimeout: (cb: () => void, ms: number) => unknown;
};

interface HubMember {
  peerId: string;
  roomId: string;
  partitioned: boolean;
  deliver: (env: SyncEnvelope) => void;
  setStatus: (status: SyncConnectionStatus) => void;
}

export class MemorySyncHub {
  private readonly members = new Map<string, HubMember>();
  private latencyMs = 0;
  sentCount = 0;
  deliveredCount = 0;
  droppedWhilePartitioned = 0;

  setLatencyMs(ms: number): void {
    this.latencyMs = Math.max(0, ms);
  }

  createTransport(roomId: string, peerId: string): MemorySyncTransport {
    return new MemorySyncTransport(this, roomId, peerId);
  }

  setPartitioned(peerId: string, partitioned: boolean): void {
    const member = this.members.get(peerId);
    if (!member) return;
    member.partitioned = partitioned;
    member.setStatus(partitioned ? 'disconnected' : 'connected');
  }

  register(member: HubMember): void {
    this.members.set(member.peerId, member);
  }

  unregister(peerId: string): void {
    this.members.delete(peerId);
  }

  broadcast(senderId: string, envelope: SyncEnvelope): void {
    this.sentCount++;
    const sender = this.members.get(senderId);
    if (!sender || sender.partitioned) {
      this.droppedWhilePartitioned++;
      return;
    }

    for (const member of this.members.values()) {
      if (member.peerId === senderId || member.roomId !== envelope.roomId) continue;
      if (member.partitioned) {
        this.droppedWhilePartitioned++;
        continue;
      }
      const sendNow = () => {
        if (member.partitioned) return;
        this.deliveredCount++;
        member.deliver(envelope);
      };
      if (this.latencyMs > 0) {
        hostTimers.setTimeout(sendNow, this.latencyMs);
      } else {
        sendNow();
      }
    }
  }
}

export class MemorySyncTransport implements SyncTransport {
  private readonly messageHandlers = new Set<(env: SyncEnvelope) => void>();
  private readonly statusHandlers = new Set<(status: SyncConnectionStatus) => void>();
  private status: SyncConnectionStatus = 'disconnected';
  private connected = false;

  constructor(
    private readonly hub: MemorySyncHub,
    readonly roomId: string,
    readonly peerId: string,
  ) {}

  private setStatus(status: SyncConnectionStatus): void {
    this.status = status;
    for (const fn of this.statusHandlers) fn(status);
  }

  getStatus(): SyncConnectionStatus {
    return this.status;
  }

  connect(): void {
    if (this.connected) return;
    this.connected = true;
    this.hub.register({
      peerId: this.peerId,
      roomId: this.roomId,
      partitioned: false,
      deliver: (env) => {
        for (const fn of this.messageHandlers) fn(env);
      },
      setStatus: (status) => this.setStatus(status),
    });
    this.setStatus('connected');
  }

  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.hub.unregister(this.peerId);
    this.setStatus('disconnected');
  }

  send(envelope: SyncEnvelope): void {
    if (!this.connected) return;
    this.hub.broadcast(this.peerId, envelope);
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
