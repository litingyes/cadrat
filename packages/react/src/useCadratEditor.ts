import { useRef, useSyncExternalStore } from 'react';
import type { BlockNode, CadratEditor, Diagnostic } from '@cadrat/core';

export interface CadratEditorSnapshot {
  blocks: BlockNode[];
  anchoredMarkdown: string;
  diagnostics: Diagnostic[];
  canUndo: boolean;
  canRedo: boolean;
}

export function useCadratEditor(editor: CadratEditor): CadratEditorSnapshot {
  const versionRef = useRef(0);
  const cacheRef = useRef<{ version: number; snap: CadratEditorSnapshot } | null>(null);

  const subscribe = (onChange: () => void) =>
    editor.subscribe(() => {
      versionRef.current++;
      onChange();
    });

  const getSnapshot = (): CadratEditorSnapshot => {
    if (!cacheRef.current || cacheRef.current.version !== versionRef.current) {
      cacheRef.current = {
        version: versionRef.current,
        snap: {
          blocks: editor.getBlocks(),
          anchoredMarkdown: editor.toAnchoredMarkdown(),
          diagnostics: editor.getDiagnostics(),
          canUndo: editor.canUndo(),
          canRedo: editor.canRedo(),
        },
      };
    }
    return cacheRef.current.snap;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
