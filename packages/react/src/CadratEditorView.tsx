import { useEffect, useRef } from 'react';
import type { CadratProposalStore } from '@cadrat/ai';
import type { CadratEditor } from '@cadrat/core';
import {
  CadratDomView,
  type CustomBlockRenderer,
  type RemoteCursorRange,
  type SelectionRectContext,
  type SlashTriggerContext,
  type VirtualScrollOptions,
} from '@cadrat/dom';

export interface CadratEditorViewProps {
  editor: CadratEditor;
  proposals?: CadratProposalStore | null;
  proposalContainer?: HTMLElement | null;
  remotePresences?: RemoteCursorRange[];
  customBlockRenderers?: Record<string, CustomBlockRenderer>;
  virtualScroll?: VirtualScrollOptions;
  experimentalEditContext?: boolean;
  showAnchorLabels?: boolean;
  eagerBlockCount?: number;
  className?: string;
  onSlashTrigger?: (ctx: SlashTriggerContext | null) => void;
  onSelectionChange?: (ctx: SelectionRectContext | null) => void;
  onViewReady?: (view: CadratDomView | null) => void;
}

export function CadratEditorView({
  editor,
  proposals = null,
  proposalContainer = null,
  remotePresences = [],
  customBlockRenderers,
  virtualScroll,
  experimentalEditContext = false,
  showAnchorLabels = false,
  eagerBlockCount = 20,
  className,
  onSlashTrigger,
  onSelectionChange,
  onViewReady,
}: CadratEditorViewProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<CadratDomView | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const view = new CadratDomView(host, editor, {
      eagerBlockCount,
      showAnchorLabels,
      proposalContainer: proposalContainer ?? undefined,
      customBlockRenderers,
      virtualScroll,
      experimentalEditContext,
      onSlashTrigger,
      onSelectionChange,
    });
    viewRef.current = view;
    onViewReady?.(view);
    return () => {
      onViewReady?.(null);
      view.destroy();
      viewRef.current = null;
    };
  }, [editor, eagerBlockCount, showAnchorLabels, virtualScroll?.container, experimentalEditContext]);

  useEffect(() => {
    viewRef.current?.setHooks({ onSlashTrigger, onSelectionChange });
  }, [onSlashTrigger, onSelectionChange]);

  useEffect(() => {
    viewRef.current?.bindProposals(proposals, proposalContainer ?? undefined);
  }, [proposals, proposalContainer]);

  useEffect(() => {
    viewRef.current?.setRemotePresences(remotePresences);
  }, [remotePresences]);

  return <div ref={hostRef} className={className} />;
}
