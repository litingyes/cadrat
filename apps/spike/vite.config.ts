import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';

const isVitest = Boolean(process.env.VITEST);

export default defineConfig({
  plugins: [wasm()],
  resolve: isVitest
    ? undefined
    : {
        // Vite 8 resolves loro-crdt's browser.default (sync XHR) in production builds;
        // force the bundler entry so WASM loads via vite-plugin-wasm / ESM integration.
        alias: [{ find: /^loro-crdt$/, replacement: 'loro-crdt/bundler' }],
      },
  optimizeDeps: {
    exclude: ['loro-crdt'],
  },
  build: {
    target: 'esnext',
  },
});
