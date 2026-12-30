import type { CadratEditor } from './editor.js';
import type { BlockAttrs, BlockNode } from './types.js';

export interface BlockSchemaSpec {
  type: string;
  label: string;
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

const BUILTIN_SCHEMAS: BlockSchemaSpec[] = [
  { type: 'paragraph', label: 'Paragraph' },
  { type: 'heading', label: 'Heading', defaultAttrs: { level: 1 } },
  { type: 'bullet', label: 'Bullet List' },
  { type: 'ordered', label: 'Ordered List' },
  { type: 'task', label: 'Task Item', defaultAttrs: { checked: false } },
  { type: 'quote', label: 'Quote' },
  { type: 'code', label: 'Code Block' },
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
      defaultAttrs: { tone: 'info' },
      shortcut: /^::: $/,
      toMarkdown: (block) => `> [!${String(block.attrs.tone ?? 'info').toUpperCase()}] ${block.text}`,
    },
  ],
  commands: {
    setCalloutTone(editor, blockId, tone) {
      if (typeof blockId !== 'string' || (tone !== 'info' && tone !== 'warning')) return;
      editor.store.updateBlockAttrs(blockId, { tone }, true, 'plugin:callout-tone');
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
