import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { BlockNode, CadratEditor, Diagnostic } from '@cadrat/core';

export interface CadratEditorSnapshot {
  blocks: BlockNode[];
  readonly anchoredMarkdown: string;
  diagnostics: Diagnostic[];
  canUndo: boolean;
  canRedo: boolean;
}

export function useCadratEditor(editor: CadratEditor): CadratEditorSnapshot {
  const versionRef = useRef(0);
  const cacheRef = useRef<{ version: number; snap: CadratEditorSnapshot } | null>(null);

  const subscribe = useCallback(
    (onChange: () => void) =>
      editor.subscribe(() => {
        versionRef.current++;
        onChange();
      }),
    [editor],
  );

  const getSnapshot = useCallback((): CadratEditorSnapshot => {
    if (!cacheRef.current || cacheRef.current.version !== versionRef.current) {
      let cachedMd: string | null = null;
      const snap: CadratEditorSnapshot = {
        blocks: editor.getBlocks(),
        get anchoredMarkdown() {
          if (cachedMd === null) cachedMd = editor.toAnchoredMarkdown();
          return cachedMd;
        },
        diagnostics: editor.getDiagnostics(),
        canUndo: editor.canUndo(),
        canRedo: editor.canRedo(),
      };
      cacheRef.current = {
        version: versionRef.current,
        snap,
      };
    }
    return cacheRef.current.snap;
  }, [editor]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
