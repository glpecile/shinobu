import { expect, mock, test } from 'bun:test';

// Import-time stub only: MMKV doesn't load under bun. Kept API-identical to the
// stub in hidden-items.test.ts — `mock.module` is a process-wide registry, so
// whichever file registers first serves every prefs module in the run.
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

const { getRecentTags, mergeRecentTags, recordRecentTags } = await import('./recent-tags');
// Asserted through the module's own storage handle, never the Map above: the
// `mock.module` registry is process-wide, so in a full run the stub registered
// by hidden-items.test.ts may be the one serving this module.
const { prefsStorage } = await import('./storage');
const KEY = 'recentTags';

test('mergeRecentTags puts the newest first, de-dupes by case, drops blanks and caps at 30', () => {
  expect(mergeRecentTags([], ['first', 'second', 'third'])).toEqual(['first', 'second', 'third']);
  expect(mergeRecentTags(['rewatch', 'nyff'], ['ReWatch'])).toEqual(['ReWatch', 'nyff']);
  expect(mergeRecentTags([], ['dupe', 'DUPE'])).toEqual(['dupe']);
  expect(mergeRecentTags([], ['  spaced  ', '', '   '])).toEqual(['spaced']);
  const existing = Array.from({ length: 30 }, (_, index) => `old-${index}`);
  const merged = mergeRecentTags(existing, ['fresh']);
  expect(merged).toHaveLength(30);
  expect(merged[0]).toBe('fresh');
  expect(merged.at(-1)).toBe('old-28');
  expect(merged).not.toContain('old-29');
});

test('recordRecentTags stores on the client only, skips empty lists and recovers from corrupt data', () => {
  // Every read in state/prefs is gated on `isServer()` (`typeof window === 'undefined'`).
  const globals = globalThis as { window?: unknown };
  prefsStorage.remove(KEY);
  delete globals.window;
  try {
    recordRecentTags(['ignored']);
    expect(prefsStorage.getString(KEY)).toBeUndefined();
    expect(getRecentTags()).toEqual([]);

    globals.window = {};
    recordRecentTags([]);
    expect(prefsStorage.getString(KEY)).toBeUndefined();
    expect(getRecentTags()).toEqual([]);
    recordRecentTags(['criterion collection', 'nyff']);
    expect(getRecentTags()).toEqual(['criterion collection', 'nyff']);

    prefsStorage.set(KEY, 'not json');
    expect(getRecentTags()).toEqual([]);
    recordRecentTags(['fresh']);
    expect(getRecentTags()).toEqual(['fresh']);
  } finally {
    delete globals.window;
    prefsStorage.remove(KEY);
  }
});
