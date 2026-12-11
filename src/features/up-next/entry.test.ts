import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import { entryLabel, episodeHref } from './entry';
import type { UpNextEntry, UpNextEpisode, UpNextRelease } from './types';

const SHOW: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Show',
  coverImage: '',
  type: 'TV',
  currentProgress: 3,
  progressUnit: 'episode',
  lastUpdated: '2026-07-22T00:00:00.000Z',
  externalIds: { trakt: 1 },
};

const FILM: NormalizedMediaItem = {
  id: 'trakt-2',
  title: 'Film',
  coverImage: '',
  type: 'MOVIE',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-22T00:00:00.000Z',
  externalIds: { trakt: 2 },
};

function episodeEntry(episode: Partial<UpNextEpisode> = {}): UpNextEntry {
  return {
    kind: 'episode',
    id: 'trakt-1-s1e4',
    item: SHOW,
    episode: { season: 1, number: 4, ...episode },
    status: 'aired',
    source: 'trakt',
  };
}

function releaseEntry(release: Partial<UpNextRelease> = {}): UpNextEntry {
  return {
    kind: 'release',
    id: 'trakt-2-theatrical',
    item: FILM,
    release: { kind: 'theatrical', date: '2026-07-24', ...release },
    status: 'upcoming',
    source: 'trakt',
  };
}

describe('entryLabel', () => {
  test('reads the code, then the title when there is one, with no fabricated season', () => {
    expect(entryLabel(episodeEntry({ title: 'The Fourth' }))).toBe('S1E4 · The Fourth');
    expect(entryLabel(episodeEntry())).toBe('S1E4');
    expect(entryLabel(episodeEntry({ title: '   ' }))).toBe('S1E4');
    expect(entryLabel(episodeEntry({ season: undefined, number: 7 }))).toBe('E7');
  });
});

describe('episodeHref', () => {
  test('opens tracker episodes by season and AniList ones by number; seasonless Simkl and releases have none', () => {
    expect(episodeHref(episodeEntry())).toBe('/episode/trakt/1/1/4');
    expect(
      episodeHref({ ...episodeEntry({ season: undefined, number: 7 }), source: 'anilist' }),
    ).toBe('/episode/trakt/1/7');
    expect(
      episodeHref({ ...episodeEntry({ season: undefined, number: 40 }), source: 'simkl' }),
    ).toBeUndefined();
    expect(episodeHref(releaseEntry())).toBeUndefined();
  });
});
