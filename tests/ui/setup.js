import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup, configure } from '@testing-library/react';

// The first render of a lazy route includes Vite's module transform in CI.
// Keep the regular test deadline and wait for actual DOM readiness.
configure({ asyncUtilTimeout: 5000 });

const unexpected = [];
globalThis.fetch = async (input) => {
  if (String(input).startsWith('/api/public-config?')) return new Response('{}', { status: 503 });
  unexpected.push('Unexpected network call in UI test');
  throw new Error(unexpected.at(-1));
};
afterEach(() => {
  cleanup();
  if (unexpected.length) throw new Error(unexpected.splice(0).join(', '));
});

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
class IntersectionObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(globalThis, 'ResizeObserver', {
  configurable: true,
  value: ResizeObserverMock,
});
Object.defineProperty(globalThis, 'IntersectionObserver', {
  configurable: true,
  value: IntersectionObserverMock,
});
HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
  clearRect() {},
  fillRect() {},
  drawImage() {},
  fillText() {},
  measureText: () => ({ width: 10 }),
  save() {},
  restore() {},
  translate() {},
  rotate() {},
  scale() {},
  beginPath() {},
  closePath() {},
  stroke() {},
  fill() {},
}));
