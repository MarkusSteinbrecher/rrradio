/// <reference lib="dom" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchOnScreen } from './on-screen';

let emit: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
const disconnect = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  disconnect.mockClear();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (e: unknown[]) => void) {
        emit = cb;
      }
      observe(): void {}
      disconnect = disconnect;
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('watchOnScreen', () => {
  const [a, b] = [document.createElement('div'), document.createElement('div')];

  it('reports the visible elements in order once scrolling settles', () => {
    const onChange = vi.fn();
    watchOnScreen([a, b], onChange, 100);
    emit([{ target: b, isIntersecting: true }]);
    emit([{ target: a, isIntersecting: true }]);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(onChange.mock.calls).toEqual([[[a, b]]]);
    emit([{ target: a, isIntersecting: false }]);
    vi.advanceTimersByTime(100);
    expect(onChange).toHaveBeenLastCalledWith([b]);
  });

  it('stops: no late report after the view changed', () => {
    const onChange = vi.fn();
    const stop = watchOnScreen([a], onChange, 100);
    emit([{ target: a, isIntersecting: true }]);
    stop();
    vi.advanceTimersByTime(200);
    expect(onChange).not.toHaveBeenCalled();
    expect(disconnect).toHaveBeenCalled();
  });
});
