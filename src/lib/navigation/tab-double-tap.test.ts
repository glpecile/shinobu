import { expect, test } from 'bun:test';

import {
  emitTabPress,
  isTabRefreshing,
  onTabDoubleTap,
  runTabRefresh,
  TAB_DOUBLE_TAP_MS,
} from './tab-double-tap';

/**
 * Each test uses its own tab name: the press window is module state (one
 * window shared by the whole app, which is the point), so reusing a name
 * would let one test's last press pair with the next test's first.
 */

function subscribe(seen: string[]): () => void {
  return onTabDoubleTap((tab) => seen.push(tab));
}

test('only two presses of the same tab inside the window are a double tap, and a triple tap fires once', async () => {
  {
    const seen: string[] = [];
    const stop = subscribe(seen);
    emitTabPress('fast', 0);
    emitTabPress('fast', 200);
    stop();
    expect(seen).toEqual(['fast']);
  }

  {
    const seen: string[] = [];
    const stop = subscribe(seen);
    emitTabPress('slow', 0);
    emitTabPress('slow', TAB_DOUBLE_TAP_MS);
    stop();
    expect(seen).toEqual([]);
  }

  {
    const seen: string[] = [];
    const stop = subscribe(seen);
    emitTabPress('home', 0);
    emitTabPress('log', 100);
    stop();
    expect(seen).toEqual([]);
  }

  {
    const seen: string[] = [];
    const stop = subscribe(seen);
    emitTabPress('triple', 0);
    emitTabPress('triple', 100);
    emitTabPress('triple', 200);
    stop();
    expect(seen).toEqual(['triple']);
  }
});

test('a tab refresh runs once at a time and clears even when it throws', async () => {
  await runTabRefresh('throws', () => {
    throw new Error('offline');
  });
  expect(isTabRefreshing('throws')).toBe(false);

  {
    let calls = 0;
    const { promise, resolve } = Promise.withResolvers<void>();
    const first = runTabRefresh('busy', () => {
      calls += 1;
      return promise;
    });
    await runTabRefresh('busy', async () => {
      calls += 1;
    });
    expect(isTabRefreshing('busy')).toBe(true);
    resolve();
    await first;
    expect(calls).toBe(1);
    expect(isTabRefreshing('busy')).toBe(false);
  }
});
