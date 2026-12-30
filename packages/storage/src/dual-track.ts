import type { CadratStore, FrontierSnapshot } from '@cadrat/core';
import {
  insertParsedBlocks,
  parseMarkdownToBlocks,
  serializeBlocksToMarkdown,
} from '@cadrat/io-markdown';
import { base64ToBytes, bytesToBase64 } from './base64.js';

export interface CadratSidecar<TShadow = unknown> {
  version: 1;
  docId: string;
  crdtSnapshotBase64: string;
  frontier: FrontierSnapshot;
  blockAnchors: Record<string, string>;
  shadowState?: TShadow;
  updatedAt: string;
}

export interface DualTrackBundle<TShadow = unknown> {
  markdown: string;
  sidecar: CadratSidecar<TShadow>;
}

export interface ExternalMarkdownDrift {
  drifted: boolean;
  currentMarkdown: string;
  externalMarkdown: string;
  changedLines: number;
}

/**
 * Exports a document as clean Git-diffable GFM Markdown plus a .cadrat/ sidecar JSON
 * containing the lossless CRDT snapshot, stable block anchors, frontier, and shadow state.
 */
export function exportDualTrack<TShadow = unknown>(
  store: CadratStore,
  options: { docId: string; shadowState?: TShadow },
): DualTrackBundle<TShadow> {
  const blocks = store.getBlocks();
  const blockAnchors: Record<string, string> = {};
  for (const blk of blocks) {
    blockAnchors[blk.id] = blk.shortId;
  }

  return {
    markdown: serializeBlocksToMarkdown(blocks),
    sidecar: {
      version: 1,
      docId: options.docId,
      crdtSnapshotBase64: bytesToBase64(store.exportSnapshot()),
      frontier: [...store.getFrontier()],
      blockAnchors,
      shadowState: options.shadowState,
      updatedAt: new Date().toISOString(),
    },
  };
}

/**
 * Imports a Dual-Track bundle back into a CadratStore.
 * When sidecar is present, restores the lossless CRDT history & returns shadowState.
 * When only external plain Markdown is provided, cold-imports via parseMarkdownToBlocks.
 */
export function importDualTrack<TShadow = unknown>(
  store: CadratStore,
  bundle: { markdown?: string; sidecar?: CadratSidecar<TShadow> },
): { source: 'sidecar' | 'markdown'; shadowState?: TShadow } {
  if (bundle.sidecar) {
    store.importUpdate(base64ToBytes(bundle.sidecar.crdtSnapshotBase64));
    return { source: 'sidecar', shadowState: bundle.sidecar.shadowState };
  }

  const md = bundle.markdown ?? '';
  const parsed = parseMarkdownToBlocks(md);
  const existing = store.getBlocks();
  if (parsed.length === 0) {
    return { source: 'markdown' };
  }

  if (existing.length === 0) {
    const firstId = store.createBlock('', { commit: false, origin: 'import-markdown' });
    insertParsedBlocks(store, firstId, 0, 0, parsed, 'import-markdown');
  } else {
    const firstId = existing[0]!.id;
    for (let i = existing.length - 1; i >= 1; i--) {
      store.deleteBlock(existing[i]!.id, false, 'import-markdown');
    }
    insertParsedBlocks(store, firstId, 0, existing[0]!.length, parsed, 'import-markdown');
  }

  return { source: 'markdown' };
}

export function detectExternalMarkdownDrift(
  store: CadratStore,
  externalMarkdown: string,
): ExternalMarkdownDrift {
  const currentMarkdown = serializeBlocksToMarkdown(store.getBlocks());
  const normCurrent = currentMarkdown.replace(/\r\n/g, '\n').trim();
  const normExternal = externalMarkdown.replace(/\r\n/g, '\n').trim();
  if (normCurrent === normExternal) {
    return { drifted: false, currentMarkdown, externalMarkdown, changedLines: 0 };
  }

  const a = normCurrent.split('\n');
  const b = normExternal.split('\n');
  const maxLen = Math.max(a.length, b.length);
  let changedLines = 0;
  for (let i = 0; i < maxLen; i++) {
    if (a[i] !== b[i]) changedLines++;
  }
  return { drifted: true, currentMarkdown, externalMarkdown, changedLines };
}
