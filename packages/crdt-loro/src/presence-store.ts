import type { BlockId } from '@cadrat/core';
import { EphemeralStore } from 'loro-crdt';

export interface RemotePresenceState {
  peerId: string;
  name: string;
  color: string;
  blockId: BlockId;
  anchorOffset: number;
  focusOffset: number;
}

/**
 * Ephemeral presence wrapper backed by Loro's EphemeralStore.
 * Tracks remote cursors/selections independently of persistent CRDT history.
 */
export class LoroPresenceStore {
  readonly ephemeral: EphemeralStore<Record<string, Record<string, string | number>>>;
  private readonly localPeerId: string;

  constructor(localPeerId: string, timeoutMs = 30_000) {
    this.localPeerId = localPeerId;
    this.ephemeral = new EphemeralStore(timeoutMs);
  }

  setLocalPresence(state: Omit<RemotePresenceState, 'peerId'>): void {
    this.ephemeral.set(this.localPeerId, {
      peerId: this.localPeerId,
      name: state.name,
      color: state.color,
      blockId: state.blockId,
      anchorOffset: state.anchorOffset,
      focusOffset: state.focusOffset,
    });
  }

  clearLocalPresence(): void {
    this.ephemeral.delete(this.localPeerId);
  }

  getAllPresences(): RemotePresenceState[] {
    const raw = this.ephemeral.getAllStates();
    const out: RemotePresenceState[] = [];
    for (const [key, val] of Object.entries(raw)) {
      if (!val || typeof val !== 'object') continue;
      const obj = val as Record<string, unknown>;
      if (typeof obj.blockId !== 'string') continue;
      out.push({
        peerId: typeof obj.peerId === 'string' ? obj.peerId : key,
        name: typeof obj.name === 'string' ? obj.name : key,
        color: typeof obj.color === 'string' ? obj.color : '#6d28d9',
        blockId: obj.blockId,
        anchorOffset: typeof obj.anchorOffset === 'number' ? obj.anchorOffset : 0,
        focusOffset: typeof obj.focusOffset === 'number' ? obj.focusOffset : 0,
      });
    }
    return out;
  }

  getRemotePresences(): RemotePresenceState[] {
    return this.getAllPresences().filter((p) => p.peerId !== this.localPeerId);
  }

  encodeAll(): Uint8Array {
    return this.ephemeral.encodeAll();
  }

  apply(bytes: Uint8Array): void {
    this.ephemeral.apply(bytes);
  }

  subscribe(listener: (presences: RemotePresenceState[]) => void): () => void {
    return this.ephemeral.subscribe(() => {
      listener(this.getAllPresences());
    });
  }

  subscribeLocalUpdates(listener: (bytes: Uint8Array) => void): () => void {
    return this.ephemeral.subscribeLocalUpdates(listener);
  }

  destroy(): void {
    this.ephemeral.destroy();
  }
}
