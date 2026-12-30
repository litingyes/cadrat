import type { CadratStore } from '@cadrat/core';
import { exportDualTrack, type DualTrackBundle } from './dual-track.js';

export interface PersistenceAdapter<TShadow = unknown> {
  load(docId: string): Promise<DualTrackBundle<TShadow> | null>;
  save(docId: string, bundle: DualTrackBundle<TShadow>): Promise<void>;
  remove(docId: string): Promise<void>;
  list(): Promise<string[]>;
}

/**
 * In-memory persistence adapter for deterministic Node/Vitest tests.
 */
export class MemoryPersistenceAdapter<TShadow = unknown>
  implements PersistenceAdapter<TShadow>
{
  private readonly records = new Map<string, string>();

  async load(docId: string): Promise<DualTrackBundle<TShadow> | null> {
    const raw = this.records.get(docId);
    return raw ? (JSON.parse(raw) as DualTrackBundle<TShadow>) : null;
  }

  async save(docId: string, bundle: DualTrackBundle<TShadow>): Promise<void> {
    this.records.set(docId, JSON.stringify(bundle));
  }

  async remove(docId: string): Promise<void> {
    this.records.delete(docId);
  }

  async list(): Promise<string[]> {
    return Array.from(this.records.keys());
  }
}

const DB_NAME = 'cadrat-local-first';
const STORE_NAME = 'documents';
const DB_VERSION = 1;

/**
 * Browser IndexedDB Local-First persistence adapter storing Dual-Track bundles.
 */
export class IndexedDbPersistenceAdapter<TShadow = unknown>
  implements PersistenceAdapter<TShadow>
{
  private dbPromise: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new Error('IndexedDB is not available in this runtime.'));
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
      });
    }
    return this.dbPromise;
  }

  async load(docId: string): Promise<DualTrackBundle<TShadow> | null> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(docId);
      req.onsuccess = () => resolve((req.result as DualTrackBundle<TShadow> | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('IndexedDB load failed'));
    });
  }

  async save(docId: string, bundle: DualTrackBundle<TShadow>): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(bundle, docId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB save failed'));
    });
  }

  async remove(docId: string): Promise<void> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(docId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB delete failed'));
    });
  }

  async list(): Promise<string[]> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAllKeys();
      req.onsuccess = () => resolve((req.result as IDBValidKey[]).map(String));
      req.onerror = () => reject(req.error ?? new Error('IndexedDB list failed'));
    });
  }
}

export interface AutoSaveController {
  flushNow(): Promise<void>;
  dispose(): void;
}

export function attachAutoSave<TShadow = unknown>(
  store: CadratStore,
  adapter: PersistenceAdapter<TShadow>,
  options: {
    docId: string;
    getShadowState?: () => TShadow;
    debounceMs?: number;
    onSaved?: (updatedAt: string) => void;
    onError?: (err: unknown) => void;
  },
): AutoSaveController {
  const debounceMs = options.debounceMs ?? 400;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;

  const persist = async (): Promise<void> => {
    const bundle = exportDualTrack(store, {
      docId: options.docId,
      shadowState: options.getShadowState?.(),
    });
    await adapter.save(options.docId, bundle);
    options.onSaved?.(bundle.sidecar.updatedAt);
  };

  const unsub = store.subscribe(() => {
    if (disposed) return;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      persist().catch((err) => options.onError?.(err));
    }, debounceMs);
  });

  return {
    async flushNow(): Promise<void> {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      await persist();
    },
    dispose(): void {
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      unsub();
    },
  };
}
