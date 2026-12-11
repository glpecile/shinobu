import { describe, expect, spyOn, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';
import { simklDiaryEntries } from './diary';
import type { SimklLibrary, SimklLibraryEntry, SimklWatchedEpisode } from './normalize';

function item(overrides: Partial<NormalizedMediaItem> & { id: string }): NormalizedMediaItem {
  return {
    title: 'Untitled',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: {},
    ...overrides,
  };
}

function libraryEntry(
  overrides: Partial<SimklLibraryEntry> & { item: NormalizedMediaItem },
): SimklLibraryEntry {
  const watchedEpisodes: SimklWatchedEpisode[] = overrides.watchedEpisodes ?? [];
  return {
    status: 'watching',
    watchedKeys: new Set(watchedEpisodes.map((episode) => `${episode.season}-${episode.number}`)),
    watchedEpisodes,
    ...overrides,
  };
}

function library(overrides: Partial<SimklLibrary> = {}): SimklLibrary {
  return { shows: [], movies: [], anime: [], ...overrides };
}

describe('simklDiaryEntries', () => {
  test('episodes flatten to one dated entry each: shows keep the season, anime drops it, undated skip', () => {
    const entries = simklDiaryEntries(
      library({
        shows: [
          libraryEntry({
            item: item({ id: 'simkl-100', title: 'Some Show' }),
            lastWatchedAt: '2026-07-31T21:00:00Z',
            watchedEpisodes: [
              { season: 2, number: 3 },
              { season: 2, number: 4, watchedAt: '2026-07-30T21:00:00Z' },
              { season: 2, number: 5, watchedAt: '2026-07-31T21:00:00Z' },
            ],
          }),
        ],
        anime: [
          libraryEntry({
            item: item({ id: 'simkl-200', type: 'ANIME', title: 'KAMUI' }),
            watchedEpisodes: [{ season: 1, number: 5, watchedAt: '2026-07-29T18:00:00Z' }],
          }),
        ],
      }),
    );
    expect(entries).toHaveLength(3);
    expect(entries[0]).toMatchObject({
      id: 'simkl-100-s2e5',
      provider: 'simkl',
      watchedAt: '2026-07-31T21:00:00Z',
      episodes: [5],
      season: 2,
    });
    expect(entries[1].id).toBe('simkl-100-s2e4');
    expect(entries[2].season).toBeUndefined();
    expect(entries[2].episodes).toEqual([5]);
    expect(entries[2].id).toBe('simkl-200-s1e5');
  });

  test('movies and anime films are one play entry; an undated movie yields none', () => {
    const entries = simklDiaryEntries(
      library({
        movies: [
          libraryEntry({
            item: item({ id: 'simkl-300', type: 'MOVIE' }),
            status: 'completed',
            lastWatchedAt: '2026-07-29T20:00:00Z',
          }),
          libraryEntry({
            item: item({ id: 'simkl-301', type: 'MOVIE' }),
            status: 'plantowatch',
          }),
        ],
        anime: [
          libraryEntry({
            item: item({ id: 'simkl-400', type: 'ANIME', isFilm: true }),
            status: 'completed',
            watchedEpisodes: [{ season: 1, number: 1, watchedAt: '2026-07-28T19:00:00Z' }],
          }),
        ],
      }),
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      id: 'simkl-300',
      provider: 'simkl',
      watchedAt: '2026-07-29T20:00:00Z',
    });
    expect(entries[0].episodes).toBeUndefined();
    expect(entries[1].id).toBe('simkl-400');
    expect(entries[1].watchedAt).toBe('2026-07-28T19:00:00Z');
    expect(entries[1].episodes).toBeUndefined();
  });

  test('caps the projection at the 500 newest entries and parses each instant once', () => {
    const watchedEpisodes: SimklWatchedEpisode[] = Array.from({ length: 600 }, (_, index) => ({
      season: 1,
      number: index + 1,
      watchedAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    }));
    const snapshot = library({
      shows: [libraryEntry({ item: item({ id: 'simkl-100' }), watchedEpisodes })],
    });
    const parse = spyOn(Date, 'parse');
    try {
      const entries = simklDiaryEntries(snapshot);
      expect(parse.mock.calls.length).toBeLessThanOrEqual(600);
      expect(entries).toHaveLength(500);
      expect(entries[0].episodes).toEqual([600]);
      expect(entries.at(-1)?.episodes).toEqual([101]);
    } finally {
      parse.mockRestore();
    }
  });
});
