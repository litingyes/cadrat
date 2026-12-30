export type SyncConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'syncing';

export type SyncEnvelopeType = 'hello' | 'snapshot' | 'update' | 'presence';

export interface SyncEnvelope {
  type: SyncEnvelopeType;
  roomId: string;
  senderId: string;
  payloadBase64?: string;
  seq?: number;
}

export interface SyncTransport {
  connect(): void;
  disconnect(): void;
  send(envelope: SyncEnvelope): void;
  onMessage(handler: (env: SyncEnvelope) => void): () => void;
  onStatusChange?(handler: (status: SyncConnectionStatus) => void): () => void;
}
