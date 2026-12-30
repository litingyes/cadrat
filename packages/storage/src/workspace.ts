import type { CadratStore } from '@cadrat/core';
import type { PersistenceAdapter } from './adapters.js';
import { exportDualTrack, importDualTrack } from './dual-track.js';

export interface ChapterMeta {
  id: string;
  title: string;
  order: number;
  updatedAt: string;
}

export interface WorkspaceManifest<TShadow = unknown> {
  version: 1;
  chapters: ChapterMeta[];
  sharedShadowState?: TShadow;
}

/**
 * Coordinates multi-chapter persistence over any PersistenceAdapter while keeping
 * one canonical domain shadow state (e.g. FictionBible) shared across chapters.
 */
export class MultiDocStorageManager<TShadow = unknown> {
  private readonly chapters = new Map<string, ChapterMeta>();
  private sharedShadowState?: TShadow;

  constructor(
    private readonly adapter: PersistenceAdapter<TShadow>,
    initial?: { chapters?: ChapterMeta[]; sharedShadowState?: TShadow },
  ) {
    for (const ch of initial?.chapters ?? []) {
      this.chapters.set(ch.id, { ...ch });
    }
    this.sharedShadowState = initial?.sharedShadowState;
  }

  getSharedShadowState(): TShadow | undefined {
    return this.sharedShadowState;
  }

  setSharedShadowState(state: TShadow): void {
    this.sharedShadowState = state;
  }

  listChapters(): ChapterMeta[] {
    return Array.from(this.chapters.values()).sort((a, b) => a.order - b.order);
  }

  registerChapter(meta: Omit<ChapterMeta, 'updatedAt'> & { updatedAt?: string }): ChapterMeta {
    const entry: ChapterMeta = {
      ...meta,
      updatedAt: meta.updatedAt ?? new Date().toISOString(),
    };
    this.chapters.set(entry.id, entry);
    return { ...entry };
  }

  async saveChapter(docId: string, store: CadratStore): Promise<void> {
    const bundle = exportDualTrack(store, {
      docId,
      shadowState: this.sharedShadowState,
    });
    await this.adapter.save(docId, bundle);
    const existing = this.chapters.get(docId);
    if (existing) {
      existing.updatedAt = bundle.sidecar.updatedAt;
    } else {
      this.chapters.set(docId, {
        id: docId,
        title: docId,
        order: this.chapters.size + 1,
        updatedAt: bundle.sidecar.updatedAt,
      });
    }
  }

  async loadChapter(
    docId: string,
    store: CadratStore,
    fallbackSeed?: () => void,
  ): Promise<{ source: 'sidecar' | 'markdown' | 'seed'; sharedShadowState?: TShadow }> {
    const saved = await this.adapter.load(docId);
    if (saved) {
      const loaded = importDualTrack(store, saved);
      // Prefer already-loaded in-memory canonical shadow state when switching chapters;
      // initialize from saved sidecar on first cold load.
      if (this.sharedShadowState === undefined && loaded.shadowState !== undefined) {
        this.sharedShadowState = loaded.shadowState;
      }
      return { source: loaded.source, sharedShadowState: this.sharedShadowState };
    }
    fallbackSeed?.();
    await this.saveChapter(docId, store);
    return { source: 'seed', sharedShadowState: this.sharedShadowState };
  }

  getManifest(): WorkspaceManifest<TShadow> {
    return {
      version: 1,
      chapters: this.listChapters(),
      sharedShadowState: this.sharedShadowState,
    };
  }
}
