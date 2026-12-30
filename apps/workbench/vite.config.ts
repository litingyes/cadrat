import { defineConfig } from 'vite';
import wasm from 'vite-plugin-wasm';

export default defineConfig({
  plugins: [wasm()],
  resolve: {
    // Vite 8 resolves loro-crdt's browser.default (sync XHR) in production builds;
    // force the bundler entry so WASM loads cleanly via vite-plugin-wasm.
    alias: [{ find: /^loro-crdt$/, replacement: 'loro-crdt/bundler' }],
  },
  optimizeDeps: {
    exclude: ['loro-crdt'],
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
  },
});
