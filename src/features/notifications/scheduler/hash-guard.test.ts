import { beforeEach, describe, expect, mock, test } from 'bun:test';

const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));

const { clearStoredHash, isCurrentHash, storeHash } = await import('./hash-guard');

describe('hash guard', () => {
  beforeEach(() => {
    store.clear();
  });

  test('only a stored hash reads as current', () => {
    expect(isCurrentHash('first')).toBe(false);
    storeHash('first');
    expect(isCurrentHash('first')).toBe(true);
    expect(isCurrentHash('second')).toBe(false);
  });

  test('clearStoredHash makes the same hash stale again', () => {
    storeHash('a/1/2/2026-07-24T00:00:00.000Z');
    clearStoredHash();
    expect(isCurrentHash('a/1/2/2026-07-24T00:00:00.000Z')).toBe(false);
  });
});
