import { describe, expect, test } from 'bun:test';

import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import {
  filterWatchlistEntries,
  formatWatchlistCount,
  parseWatchlistProvider,
  watchlistFilterOptions,
  watchlistProviderCounts,
  watchlistTotal,
} from './filter';
import type { WatchlistEntry } from '@/lib/core/watchlist/types';

function entry(id: string, sources: ProviderId[]): WatchlistEntry {
  return {
    id,
    item: { id, title: id, type: 'MOVIE' } as NormalizedMediaItem,
    sources,
    sourceIds: [id],
  };
}

const ENTRIES = [
  entry('dune', ['simkl', 'letterboxd']),
  entry('frieren', ['anilist', 'simkl']),
  entry('andor', ['trakt']),
  entry('aftersun', ['letterboxd']),
];

describe('parseWatchlistProvider', () => {
  test('accepts a registered provider; a junk param shows the whole watchlist, never an error', () => {
    expect(parseWatchlistProvider('letterboxd')).toBe('letterboxd');
    for (const raw of ['plex', '', undefined, null, 42, ['trakt']]) {
      expect(parseWatchlistProvider(raw)).toBeNull();
    }
  });
});

describe('filtering and counting', () => {
  test('narrows by provider and counts per provider, with partial legs shown as a floor', () => {
    expect(filterWatchlistEntries(ENTRIES, null)).toHaveLength(4);
    expect(filterWatchlistEntries(ENTRIES, 'letterboxd').map((e) => e.id)).toEqual([
      'dune',
      'aftersun',
    ]);

    expect(watchlistProviderCounts(ENTRIES)).toEqual([
      { provider: 'trakt', count: 1, partial: false },
      { provider: 'anilist', count: 1, partial: false },
      { provider: 'letterboxd', count: 2, partial: false },
      { provider: 'simkl', count: 2, partial: false },
    ]);
    const counts = watchlistProviderCounts(ENTRIES, ['letterboxd']);
    expect(counts.find((o) => o.provider === 'letterboxd')?.partial).toBe(true);
    expect(counts.filter((o) => o.partial)).toHaveLength(1);

    expect(formatWatchlistCount(46, true)).toBe('46+');
    expect(formatWatchlistCount(46, false)).toBe('46');
    expect(watchlistTotal(ENTRIES, ['letterboxd'])).toEqual({ count: 4, partial: true });
    expect(watchlistTotal(ENTRIES)).toEqual({ count: 4, partial: false });
  });
});

describe('watchlistFilterOptions', () => {
  test('adds an empty option for the active provider, keeping partial flags; otherwise the counts', () => {
    const options = watchlistFilterOptions(ENTRIES, 'serializd');
    expect(options.find((o) => o.provider === 'serializd')).toEqual({
      provider: 'serializd',
      count: 0,
      partial: false,
    });

    const partial = watchlistFilterOptions(ENTRIES, 'serializd', ['serializd', 'letterboxd']);
    expect(partial.find((o) => o.provider === 'serializd')?.partial).toBe(true);
    expect(partial.find((o) => o.provider === 'letterboxd')?.partial).toBe(true);

    expect(watchlistFilterOptions(ENTRIES, 'trakt')).toEqual(watchlistProviderCounts(ENTRIES));
    expect(watchlistFilterOptions(ENTRIES, null)).toEqual(watchlistProviderCounts(ENTRIES));
  });
});
