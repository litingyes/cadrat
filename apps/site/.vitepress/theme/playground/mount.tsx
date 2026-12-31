import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@cadrat/dom/styles.css';
import './styles.css';
import { App } from './App';

export function mountPlayground(container: HTMLElement): () => void {
  const root = createRoot(container);
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  return () => {
    root.unmount();
  };
}
