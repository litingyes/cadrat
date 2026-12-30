import type { CadratEditor } from './editor.js';
import { createDefaultTableData } from './table-utils.js';
import type { BlockAttrs, BlockNode, CalloutTone } from './types.js';

export type BlockSchemaGroup = 'text' | 'list' | 'container' | 'media' | 'void' | 'structured';

export interface BlockSchemaSpec {
  type: string;
  label: string;
  group?: BlockSchemaGroup;
  isVoid?: boolean;
  supportsChildren?: boolean;
  multiline?: boolean;
  defaultAttrs?: BlockAttrs;
  shortcut?: RegExp;
  toMarkdown?: (block: BlockNode) => string;
  fromMarkdown?: (line: string) => { attrs: BlockAttrs; text: string } | null;
}

export type PluginCommand = (editor: CadratEditor, ...args: unknown[]) => unknown;

export interface CadratPlugin {
  id: string;
  blocks?: BlockSchemaSpec[];
  commands?: Record<string, PluginCommand>;
}

const VALID_CALLOUT_TONES = new Set<CalloutTone>(['info', 'warning', 'tip', 'danger', 'note']);

const BUILTIN_SCHEMAS: BlockSchemaSpec[] = [
  { type: 'paragraph', label: 'Paragraph', group: 'text' },
  { type: 'heading', label: 'Heading', group: 'text', defaultAttrs: { level: 1 } },
  { type: 'bullet', label: 'Bullet List', group: 'list', supportsChildren: true },
  { type: 'ordered', label: 'Ordered List', group: 'list', supportsChildren: true },
  {
    type: 'task',
    label: 'Task Item',
    group: 'list',
    supportsChildren: true,
    defaultAttrs: { checked: false },
  },
  { type: 'quote', label: 'Quote', group: 'container', supportsChildren: true, multiline: true },
  { type: 'code', label: 'Code Block', group: 'text', multiline: true },
  { type: 'divider', label: 'Divider', group: 'void', isVoid: true },
  { type: 'image', label: 'Image', group: 'media', defaultAttrs: { src: '', alt: '' } },
  {
    type: 'table',
    label: 'Table',
    group: 'structured',
    defaultAttrs: { table: createDefaultTableData(3, 3, true) },
  },
  {
    type: 'details',
    label: 'Details',
    group: 'container',
    supportsChildren: true,
    defaultAttrs: { open: true },
  },
  {
    type: 'callout',
    label: 'Callout',
    group: 'container',
    supportsChildren: true,
    defaultAttrs: { tone: 'info' },
  },
  {
    type: 'math',
    label: 'Math Block',
    group: 'text',
    multiline: true,
    defaultAttrs: { display: 'block' },
  },
  {
    type: 'embed',
    label: 'Embed',
    group: 'media',
    defaultAttrs: { kind: 'bookmark', src: '' },
  },
];

export class CadratSchemaRegistry {
  private readonly blocks = new Map<string, BlockSchemaSpec>();
  private readonly commands = new Map<string, PluginCommand>();
  private readonly pluginIds = new Set<string>();

  constructor() {
    for (const spec of BUILTIN_SCHEMAS) {
      this.blocks.set(spec.type, spec);
    }
  }

  registerPlugin(plugin: CadratPlugin): void {
    if (this.pluginIds.has(plugin.id)) return;
    this.pluginIds.add(plugin.id);

    for (const block of plugin.blocks ?? []) {
      this.blocks.set(block.type, block);
    }
    for (const [name, fn] of Object.entries(plugin.commands ?? {})) {
      this.commands.set(name, fn);
    }
  }

  getBlockSchema(type: string): BlockSchemaSpec | undefined {
    return this.blocks.get(type);
  }

  listBlockSchemas(): BlockSchemaSpec[] {
    return Array.from(this.blocks.values());
  }

  listPlugins(): string[] {
    return Array.from(this.pluginIds);
  }

  matchShortcut(textBeforeCaret: string): { type: string; attrs: BlockAttrs; prefixLength: number } | null {
    for (const spec of this.blocks.values()) {
      if (!spec.shortcut) continue;
      if (spec.shortcut.test(textBeforeCaret)) {
        return {
          type: spec.type,
          attrs: { ...(spec.defaultAttrs ?? {}) },
          prefixLength: textBeforeCaret.length,
        };
      }
    }
    return null;
  }

  runCommand(name: string, editor: CadratEditor, ...args: unknown[]): unknown {
    const fn = this.commands.get(name);
    if (!fn) {
      throw new Error(`Unknown plugin command: ${name}`);
    }
    return fn(editor, ...args);
  }
}

export const calloutPlugin: CadratPlugin = {
  id: 'cadrat/callout',
  blocks: [
    {
      type: 'callout',
      label: 'Callout',
      group: 'container',
      supportsChildren: true,
      defaultAttrs: { tone: 'info' },
      shortcut: /^::: $/,
      toMarkdown: (block) => `> [!${String(block.attrs.tone ?? 'info').toUpperCase()}] ${block.text}`,
    },
  ],
  commands: {
    setCalloutTone(editor, blockId, tone) {
      if (typeof blockId !== 'string' || typeof tone !== 'string' || !VALID_CALLOUT_TONES.has(tone as CalloutTone)) {
        return;
      }
      editor.store.updateBlockAttrs(blockId, { tone: tone as CalloutTone }, true, 'plugin:callout-tone');
    },
  },
};

export const sceneBeatPlugin: CadratPlugin = {
  id: 'cadrat/scene-beat',
  blocks: [
    {
      type: 'scene-beat',
      label: 'Scene Beat',
      defaultAttrs: { expanded: false },
      shortcut: /^@@ $/,
      toMarkdown: (block) => `@@ ${block.text}`,
    },
  ],
  commands: {
    toggleBeatExpanded(editor, blockId) {
      if (typeof blockId !== 'string') return false;
      const blk = editor.getBlock(blockId);
      if (!blk) return false;
      const next = !blk.attrs.expanded;
      editor.store.updateBlockAttrs(blockId, { expanded: next }, true, 'plugin:beat-toggle');
      return next;
    },
  },
};
