import type { SyncConnectionStatus, SyncEnvelope, SyncTransport } from './types.js';

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface WebSocketSyncTransportOptions {
  url: string;
  createWebSocket?: WebSocketFactory;
  baseDelayMs?: number;
  maxDelayMs?: number;
  maxQueuedMessages?: number;
}

const WS_OPEN = 1;
const hostTimers = globalThis as unknown as {
  setTimeout: (cb: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
};

/**
 * Runtime-agnostic WebSocket sync transport with offline outbound queueing
 * and exponential backoff reconnection.
 */
export class WebSocketSyncTransport implements SyncTransport {
  private ws: WebSocketLike | null = null;
  private status: SyncConnectionStatus = 'disconnected';
  private closedByUser = false;
  private attempt = 0;
  private reconnectTimer: unknown = null;
  private readonly outboundQueue: string[] = [];
  private readonly messageHandlers = new Set<(env: SyncEnvelope) => void>();
  private readonly statusHandlers = new Set<(status: SyncConnectionStatus) => void>();
  private readonly factory: WebSocketFactory;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxQueuedMessages: number;

  constructor(private readonly options: WebSocketSyncTransportOptions) {
    this.baseDelayMs = options.baseDelayMs ?? 200;
    this.maxDelayMs = options.maxDelayMs ?? 10_000;
    this.maxQueuedMessages = options.maxQueuedMessages ?? 500;
    this.factory =
      options.createWebSocket ??
      ((url: string) => {
        const Ctor = (globalThis as unknown as { WebSocket?: new (u: string) => WebSocketLike })
          .WebSocket;
        if (typeof Ctor !== 'function') {
          throw new Error('Global WebSocket is unavailable; pass createWebSocket.');
        }
        return new Ctor(url);
      });
  }

  private setStatus(status: SyncConnectionStatus): void {
    this.status = status;
    for (const fn of this.statusHandlers) fn(status);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      hostTimers.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private openSocket(): void {
    this.setStatus('connecting');
    const socket = this.factory(this.options.url);
    this.ws = socket;

    socket.onopen = () => {
      if (this.ws !== socket || this.closedByUser) return;
      this.attempt = 0;
      this.setStatus('connected');
      while (this.outboundQueue.length > 0 && socket.readyState === WS_OPEN) {
        socket.send(this.outboundQueue.shift()!);
      }
    };

    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      try {
        const parsed = JSON.parse(event.data) as SyncEnvelope;
        if (parsed && typeof parsed.type === 'string') {
          for (const fn of this.messageHandlers) fn(parsed);
        }
      } catch {
        // Ignore malformed non-Cadrat frames.
      }
    };

    socket.onerror = () => {
      // onclose handles reconnect transition.
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      if (this.closedByUser) {
        this.setStatus('disconnected');
        return;
      }
      this.setStatus('disconnected');
      const delay = Math.min(this.maxDelayMs, this.baseDelayMs * Math.pow(2, this.attempt++));
      this.clearReconnectTimer();
      this.reconnectTimer = hostTimers.setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.closedByUser) {
          this.openSocket();
        }
      }, delay);
    };
  }

  connect(): void {
    if (this.ws) return;
    this.closedByUser = false;
    this.openSocket();
  }

  disconnect(): void {
    this.closedByUser = true;
    this.clearReconnectTimer();
    const socket = this.ws;
    this.ws = null;
    if (socket) {
      socket.onopen = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.onmessage = null;
      socket.close();
    }
    this.setStatus('disconnected');
  }

  send(envelope: SyncEnvelope): void {
    const serialized = JSON.stringify(envelope);
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(serialized);
      return;
    }
    if (this.outboundQueue.length >= this.maxQueuedMessages) {
      this.outboundQueue.shift();
    }
    this.outboundQueue.push(serialized);
  }

  getQueuedCount(): number {
    return this.outboundQueue.length;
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
