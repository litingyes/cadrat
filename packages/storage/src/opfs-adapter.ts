import { IndexedDbPersistenceAdapter, type PersistenceAdapter } from './adapters.js';
import type { CadratSidecar, DualTrackBundle } from './dual-track.js';

export interface OpfsWritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

export interface OpfsFileHandleLike {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<OpfsWritableLike>;
}

export interface OpfsDirectoryHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string): Promise<void>;
  entries(): AsyncIterable<[string, { kind: 'file' | 'directory' }]>;
}

export function supportsOpfs(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.storage !== 'undefined' &&
    typeof navigator.storage.getDirectory === 'function'
  );
}

const DEFAULT_DIR = 'cadrat-workspace';
const SIDECAR_SUFFIX = '.cadrat.json';
const MD_SUFFIX = '.md';

function safeFileKey(docId: string): string {
  return docId.replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Origin Private File System (OPFS) adapter storing real `<docId>.md` and
 * `<docId>.cadrat.json` Dual-Track files inside a private workspace folder.
 */
export class OpfsPersistenceAdapter<TShadow = unknown>
  implements PersistenceAdapter<TShadow>
{
  private dirPromise: Promise<OpfsDirectoryHandleLike> | null = null;
  private readonly dirName: string;
  private readonly getRoot?: () => Promise<OpfsDirectoryHandleLike>;

  constructor(options: { dirName?: string; getRoot?: () => Promise<OpfsDirectoryHandleLike> } = {}) {
    this.dirName = options.dirName ?? DEFAULT_DIR;
    this.getRoot = options.getRoot;
  }

  private async getDir(): Promise<OpfsDirectoryHandleLike> {
    if (!this.dirPromise) {
      const rootResolver =
        this.getRoot ??
        (() => {
          if (!supportsOpfs()) {
            return Promise.reject(new Error('OPFS is not available in this runtime.'));
          }
          return navigator.storage.getDirectory() as unknown as Promise<OpfsDirectoryHandleLike>;
        });
      this.dirPromise = rootResolver().then((root) =>
        root.getDirectoryHandle(this.dirName, { create: true }),
      );
    }
    return this.dirPromise;
  }

  async load(docId: string): Promise<DualTrackBundle<TShadow> | null> {
    const dir = await this.getDir();
    const key = safeFileKey(docId);
    try {
      const mdHandle = await dir.getFileHandle(`${key}${MD_SUFFIX}`);
      const scHandle = await dir.getFileHandle(`${key}${SIDECAR_SUFFIX}`);
      const [markdown, sidecarRaw] = await Promise.all([
        mdHandle.getFile().then((f) => f.text()),
        scHandle.getFile().then((f) => f.text()),
      ]);
      const sidecar = JSON.parse(sidecarRaw) as CadratSidecar<TShadow>;
      return { markdown, sidecar };
    } catch {
      return null;
    }
  }

  async save(docId: string, bundle: DualTrackBundle<TShadow>): Promise<void> {
    const dir = await this.getDir();
    const key = safeFileKey(docId);

    const mdHandle = await dir.getFileHandle(`${key}${MD_SUFFIX}`, { create: true });
    const mdWriter = await mdHandle.createWritable();
    await mdWriter.write(bundle.markdown);
    await mdWriter.close();

    const scHandle = await dir.getFileHandle(`${key}${SIDECAR_SUFFIX}`, { create: true });
    const scWriter = await scHandle.createWritable();
    await scWriter.write(JSON.stringify(bundle.sidecar, null, 2));
    await scWriter.close();
  }

  async remove(docId: string): Promise<void> {
    const dir = await this.getDir();
    const key = safeFileKey(docId);
    await dir.removeEntry(`${key}${MD_SUFFIX}`).catch(() => undefined);
    await dir.removeEntry(`${key}${SIDECAR_SUFFIX}`).catch(() => undefined);
  }

  async list(): Promise<string[]> {
    const dir = await this.getDir();
    const ids: string[] = [];
    for await (const [name, entry] of dir.entries()) {
      if (entry.kind === 'file' && name.endsWith(SIDECAR_SUFFIX)) {
        ids.push(name.slice(0, -SIDECAR_SUFFIX.length));
      }
    }
    return ids.sort();
  }
}

export function createBrowserPersistenceAdapter<TShadow = unknown>(
  options: { prefer?: 'opfs' | 'idb'; dirName?: string } = {},
): PersistenceAdapter<TShadow> {
  if (options.prefer === 'opfs' && supportsOpfs()) {
    return new OpfsPersistenceAdapter<TShadow>({ dirName: options.dirName });
  }
  if (options.prefer === 'idb') {
    return new IndexedDbPersistenceAdapter<TShadow>();
  }
  return supportsOpfs()
    ? new OpfsPersistenceAdapter<TShadow>({ dirName: options.dirName })
    : new IndexedDbPersistenceAdapter<TShadow>();
}
