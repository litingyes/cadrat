import { defineConfig } from 'vitepress';
import wasm from 'vite-plugin-wasm';

export default defineConfig({
  title: 'Cadrat',
  description: 'A framework-agnostic, CRDT-native block editor kernel for human-in-the-loop AI editing.',
  cleanUrls: true,
  themeConfig: {
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'Architecture', link: '/guide/architecture' },
      { text: 'Benchmarks', link: '/guide/packages-and-benchmarks' },
      { text: 'Live Demo', link: '/demo/' },
    ],
    sidebar: [
      {
        text: 'Introduction',
        items: [
          { text: 'Getting Started', link: '/guide/getting-started' },
          { text: 'Architecture', link: '/guide/architecture' },
        ],
      },
      {
        text: 'Core Guides',
        items: [
          { text: 'AI Proposals & Shadow State', link: '/guide/ai-and-shadow-state' },
          { text: 'Sync & Frontier Time-Travel', link: '/guide/sync-and-time-travel' },
          { text: 'Plugins, Storage & Virtualization', link: '/guide/plugins-and-storage' },
          { text: 'Packages & Benchmarks (v1.0)', link: '/guide/packages-and-benchmarks' },
        ],
      },
      {
        text: 'Interactive',
        items: [{ text: 'CRDT & Highlight Demo', link: '/demo/' }],
      },
    ],
    socialLinks: [
      { icon: 'github', link: 'https://github.com/litingyes/cadrat' },
    ],
  },
  vue: {
    template: {
      compilerOptions: {
        isCustomElement: (tag: string) => tag.startsWith('cadrat-'),
      },
    },
  },
  vite: {
    plugins: [wasm()],
    resolve: {
      // Vite 8 resolves loro-crdt's browser.default (sync XHR) in production builds;
      // force the bundler entry so WASM loads cleanly via vite-plugin-wasm.
      alias: [{ find: /^loro-crdt$/, replacement: 'loro-crdt/bundler' }],
    },
    optimizeDeps: {
      exclude: ['loro-crdt'],
    },
    build: {
      target: 'esnext',
    },
  },
});
