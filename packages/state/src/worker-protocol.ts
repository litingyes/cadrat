import type { ShadowProjector, ShadowWorkerRequest, ShadowWorkerResponse } from './types.js';

export interface WorkerPortLike {
  postMessage(message: unknown): void;
  addEventListener?(type: 'message', listener: (ev: { data: unknown }) => void): void;
  removeEventListener?(type: 'message', listener: (ev: { data: unknown }) => void): void;
}

export function createShadowWorkerHandler<TState>(projector: ShadowProjector<TState>) {
  return (message: unknown): ShadowWorkerResponse | null => {
    const req = message as ShadowWorkerRequest<TState>;
    if (!req || req.type !== 'analyze') return null;
    const result = projector.analyze(req.blocks, req.state);
    return {
      id: req.id,
      type: 'result',
      result,
    };
  };
}

export function attachWorkerPort<TState>(
  port: WorkerPortLike,
  projector: ShadowProjector<TState>,
): () => void {
  const handle = createShadowWorkerHandler(projector);
  const listener = (ev: { data: unknown }) => {
    const response = handle(ev.data);
    if (response) {
      port.postMessage(response);
    }
  };
  port.addEventListener?.('message', listener);
  return () => {
    port.removeEventListener?.('message', listener);
  };
}
