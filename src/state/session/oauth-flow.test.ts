import { afterEach, beforeEach, describe, expect, jest, mock, test } from 'bun:test';

const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
  }),
}));

const { redirectToOAuth } = await import('./oauth-flow');

describe('redirectToOAuth', () => {
  const originalWindow = globalThis.window;
  let assigned: string[] = [];
  let listeners = new Map<string, Set<() => void>>();

  beforeEach(() => {
    jest.useFakeTimers();
    assigned = [];
    listeners = new Map();
    globalThis.window = {
      location: { assign: (url: string) => assigned.push(url) },
      addEventListener: (type: string, fn: () => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
    } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    jest.useRealTimers();
    globalThis.window = originalWindow;
  });

  test('stays pending across the redirect and settles on pageshow', async () => {
    let settled = false;
    const pending = redirectToOAuth('https://example.com/auth').then(() => {
      settled = true;
    });

    expect(assigned).toEqual(['https://example.com/auth']);
    await Promise.resolve();
    expect(settled).toBe(false);

    for (const listener of listeners.get('pageshow') ?? []) listener();
    await pending;
    expect(settled).toBe(true);
  });

  test('settles after the fallback timeout if navigation never unloads', async () => {
    let settled = false;
    const pending = redirectToOAuth('https://example.com/auth').then(() => {
      settled = true;
    });

    jest.advanceTimersByTime(9_999);
    await Promise.resolve();
    expect(settled).toBe(false);

    jest.advanceTimersByTime(1);
    await pending;
    expect(settled).toBe(true);
  });
});
