<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';

const hostRef = ref<HTMLElement | null>(null);
const mounted = ref(false);
const errorMsg = ref('');

let disposed = false;
let unmountPlayground: (() => void) | null = null;

onMounted(async () => {
  try {
    const { mountPlayground } = await import('../playground/mount');
    if (disposed || !hostRef.value) return;
    unmountPlayground = mountPlayground(hostRef.value);
    mounted.value = true;
  } catch (err) {
    if (!disposed) {
      errorMsg.value = err instanceof Error ? err.message : String(err);
    }
  }
});

onBeforeUnmount(() => {
  disposed = true;
  unmountPlayground?.();
  unmountPlayground = null;
});
</script>

<template>
  <div class="wb-root">
    <div v-if="!mounted && !errorMsg" class="wb-host-loading">
      <main class="wb-host-loading-card">
        <h1>Cadrat Playground · 长文创作工作台</h1>
        <p>
          Interactive CRDT-native block editor workbench with Loro CRDT, 14 built-in blocks,
          Web Worker Shadow State continuity linter, streaming AI Proposals, multi-tab sync,
          Frontier time-travel, and 1,500-block virtual scrolling.
        </p>
        <p class="wb-host-loading-status">
          Initializing Cadrat Playground (React 19 + Loro CRDT + Web Worker)…
        </p>
      </main>
    </div>
    <p v-if="errorMsg" class="wb-host-error">
      Failed to initialize Cadrat Playground: {{ errorMsg }}
    </p>
    <div ref="hostRef" class="wb-host-mount" />
  </div>
</template>

<style scoped>
.wb-host-loading-card {
  max-width: 640px;
  padding: 24px 28px;
  margin: 0 16px;
  border-radius: 12px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  line-height: 1.6;
}
.wb-host-loading-card h1 {
  margin: 0 0 10px;
  font-size: 1.5rem;
  font-weight: 700;
  line-height: 1.3;
}
.wb-host-loading-card p {
  margin: 0 0 10px;
  font-size: 0.95rem;
}
.wb-host-loading-status {
  margin-bottom: 0;
  font-size: 0.85rem;
  color: var(--vp-c-text-2);
}
</style>
