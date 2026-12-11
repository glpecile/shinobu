import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, renderHook } = await import('@testing-library/react');

// Native MMKV cannot load under bun; preserve its key-change notifications.
const store = new Map<string, string | boolean>();
const listeners = new Set<(key: string) => void>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string | boolean) => {
      store.set(key, value);
      for (const listener of listeners) listener(key);
    },
    remove: (key: string) => {
      const removed = store.delete(key);
      if (removed) for (const listener of listeners) listener(key);
      return removed;
    },
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: (listener: (key: string) => void) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  }),
}));

const { setDiaryDayCollapsed, useCollapsedDiaryDays } = await import('./collapsed-diary-days');
const { setSectionCollapsed } = await import('./collapsed-sections');
const { prefsStorage } = await import('./storage');
const {
  hideItem,
  hideList,
  unhideItem,
  unhideList,
  useHiddenItems,
  useHiddenLists,
  visibleByIds,
  visibleItems,
} = await import('./hidden-items');

const items = [{ id: 'trakt-1' }, { id: 'trakt-2' }, { id: 'trakt-3' }];

test('preference snapshots change only on their own keys, and hidden items read legacy values', () => {
  const read = renderHook(() => ({
    items: useHiddenItems(),
    lists: useHiddenLists(),
    days: useCollapsedDiaryDays(),
  }));
  try {
    const initial = read.result.current;
    act(() => setSectionCollapsed('trending', true));
    expect(read.result.current.items).toBe(initial.items);
    expect(read.result.current.lists).toBe(initial.lists);
    expect(read.result.current.days).toBe(initial.days);

    act(() => hideItem({ id: 'trakt-1', title: 'Film', type: 'MOVIE' }));
    expect(read.result.current.lists).toBe(initial.lists);
    const hiddenItems = read.result.current.items;

    act(() => hideList({ id: 'watchlist', title: 'Watchlist' }));
    expect(read.result.current.items).toBe(hiddenItems);
    expect(read.result.current.days).toBe(initial.days);

    act(() => setDiaryDayCollapsed('2026-10-23', true));
    expect(read.result.current).toEqual({
      items: [{ id: 'trakt-1', title: 'Film', type: 'MOVIE' }],
      lists: [{ id: 'watchlist', title: 'Watchlist' }],
      days: new Set(['2026-10-23']),
    });

    act(() => {
      unhideItem('trakt-1');
      unhideList('watchlist');
      setDiaryDayCollapsed('2026-10-23', false);
    });
    expect(read.result.current).toEqual({ items: [], lists: [], days: new Set() });
  } finally {
    read.unmount();
    store.clear();
  }
  for (const saved of ['Old film', '{"title":"Old film","type":"UNKNOWN","id":"wrong-item"}']) {
    const legacy = renderHook(() => useHiddenItems());
    try {
      act(() => prefsStorage.set('hiddenItem.trakt-9', saved));
      expect(legacy.result.current).toEqual([{ id: 'trakt-9', title: 'Old film' }]);
    } finally {
      legacy.unmount();
      store.clear();
    }
  }
});

const idsOf = (row: { ids: string[] }) => row.ids;

test('visible filters drop hidden ids, merged rows by any id, and keep the array when nothing matches', () => {
  expect(visibleItems(items, [])).toBe(items);
  expect(visibleItems(items, [{ id: 'trakt-2', title: 'Show 2' }])).toEqual([
    { id: 'trakt-1' },
    { id: 'trakt-3' },
  ]);

  const rows = [
    { key: 'a', ids: ['trakt-1', 'letterboxd-heat'] },
    { key: 'b', ids: ['anilist-2'] },
    { key: 'c', ids: ['letterboxd-drive'] },
  ];
  expect(
    visibleByIds(rows, [{ id: 'letterboxd-heat', title: 'Heat' }], idsOf).map((row) => row.key),
  ).toEqual(['b', 'c']);
  expect(visibleByIds(rows, [{ id: 'trakt-999', title: 'Elsewhere' }], idsOf)).toBe(rows);
});
