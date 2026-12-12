import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import { calendarBadges, continueWatchingBadges, isNewEpisode } from './badges';
import type { UpNextEpisode, UpNextEpisodeEntry } from './types';

const NOW = new Date(2026, 6, 23, 20, 0);

function localInstant(month: number, day: number, hours = 12): string {
  return new Date(2026, month - 1, day, hours).toISOString();
}

const ITEM: NormalizedMediaItem = {
  id: 'trakt-1',
  title: 'Show',
  coverImage: '',
  type: 'TV',
  currentProgress: 3,
  progressUnit: 'episode',
  lastUpdated: '2026-07-22T00:00:00.000Z',
  externalIds: { trakt: 1 },
};

function entry(
  episode: Partial<UpNextEpisode> = {},
  item: NormalizedMediaItem = ITEM,
): UpNextEpisodeEntry {
  return {
    kind: 'episode',
    id: 'trakt-1-s1e4',
    item,
    episode: { season: 1, number: 4, ...episode },
    status: 'aired',
    source: 'trakt',
  };
}

describe('isNewEpisode', () => {
  test('an episode aired in the last six days is new; older or undated ones are not', () => {
    expect(isNewEpisode(entry({ firstAired: localInstant(7, 23, 9) }), NOW)).toBe(true);
    expect(isNewEpisode(entry({ firstAired: localInstant(7, 18) }), NOW)).toBe(true);
    expect(isNewEpisode(entry({ firstAired: localInstant(7, 16) }), NOW)).toBe(false);
    expect(isNewEpisode(entry(), NOW)).toBe(false);
  });
});

describe('continueWatchingBadges', () => {
  test('runtime with a show fallback, then New, and a behind pill only from two episodes up', () => {
    expect(continueWatchingBadges(entry({ runtime: 48 }), NOW)).toEqual([{ label: '48m' }]);
    expect(continueWatchingBadges(entry({}, { ...ITEM, runtime: 24 }), NOW)).toEqual([
      { label: '24m' },
    ]);
    expect(
      continueWatchingBadges(entry({ runtime: 48, firstAired: localInstant(7, 22) }), NOW),
    ).toEqual([{ label: '48m' }, { label: 'New', tone: 'accent' }]);
    expect(continueWatchingBadges({ ...entry(), episodesBehind: 1284 }, NOW)).toContainEqual({
      label: '1,284 behind',
    });
    expect(continueWatchingBadges({ ...entry(), episodesBehind: 1 }, NOW)).toEqual([]);
    expect(continueWatchingBadges(entry(), NOW)).toEqual([]);
    expect(
      continueWatchingBadges({ ...entry({ runtime: Infinity }), episodesBehind: Infinity }, NOW),
    ).toEqual([]);
  });
});

describe('calendarBadges', () => {
  test('relative day then local time; a date-only air date drops the time; no instant, no badges', () => {
    expect(calendarBadges(entry({ firstAired: localInstant(7, 24, 21) }), NOW)).toEqual([
      { label: 'Tomorrow', tone: 'accent' },
      { label: '21:00' },
    ]);
    expect(calendarBadges(entry({ firstAired: '2026-07-24' }), NOW)).toEqual([
      { label: 'Tomorrow', tone: 'accent' },
    ]);
    expect(calendarBadges(entry(), NOW)).toEqual([]);
  });
});
