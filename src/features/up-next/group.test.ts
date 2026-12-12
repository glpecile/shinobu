import { describe, expect, test } from 'bun:test';

import { groupDayEntries, groupLabel, soloGroup } from './group';
import type { UpNextEntry } from '@/lib/core/up-next/types';
import type { NormalizedMediaItem } from '@/types/media';

function item(id: string, title = 'Batman: Caped Crusader'): NormalizedMediaItem {
  return {
    id,
    title,
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-27T00:00:00.000Z',
    externalIds: {},
  };
}

function episode(
  itemId: string,
  season: number | undefined,
  number: number,
  firstAired = '2026-07-31T04:00:00.000Z',
): UpNextEntry {
  return {
    kind: 'episode',
    id: season == null ? `${itemId}-e${number}` : `${itemId}-s${season}e${number}`,
    item: item(itemId),
    episode: {
      ...(season == null ? {} : { season }),
      number,
      firstAired,
    },
    status: 'upcoming',
    source: 'trakt',
  };
}

function release(itemId: string, kind: 'theatrical' | 'digital' | 'physical'): UpNextEntry {
  return {
    kind: 'release',
    id: `${itemId}-${kind}`,
    item: item(itemId, 'Dune: Part Three'),
    release: { kind, date: '2026-07-31' },
    status: 'upcoming',
    source: 'trakt',
  };
}

describe('groupDayEntries', () => {
  test('collapses one show’s episodes into a group keyed by the show, never a film’s release rows', () => {
    const entries = Array.from({ length: 10 }, (_, index) => episode('trakt-1', 2, index + 1));
    const drop = groupDayEntries(entries);
    expect(drop).toHaveLength(1);
    expect(drop[0]?.entries).toHaveLength(10);
    expect(drop[0]?.lead).toBe(entries[0]!);
    expect(drop[0]?.id).toBe('episode:trakt-1');

    const mixed = groupDayEntries([
      episode('trakt-1', 2, 1),
      episode('trakt-2', 1, 4),
      episode('trakt-1', 2, 2),
    ]);
    expect(mixed).toHaveLength(2);
    expect(mixed.map((group) => group.entries.length)).toEqual([2, 1]);

    const releases = groupDayEntries([
      release('trakt-9', 'theatrical'),
      release('trakt-9', 'digital'),
    ]);
    expect(releases).toHaveLength(2);
    expect(releases.every((group) => group.entries.length === 1)).toBe(true);
  });
});

describe('groupLabel', () => {
  test('a single entry keeps its label; a batch names one shared, stated season and the count', () => {
    expect(groupLabel(soloGroup(episode('trakt-1', 2, 1)))).toBe('S2E1');
    const [sameSeason] = groupDayEntries([
      episode('trakt-1', 2, 1),
      episode('trakt-1', 2, 2),
      episode('trakt-1', 2, 3),
    ]);
    expect(groupLabel(sameSeason!)).toBe('Season 2 · 3 episodes');
    const [twoSeasons] = groupDayEntries([episode('trakt-1', 1, 12), episode('trakt-1', 2, 1)]);
    expect(groupLabel(twoSeasons!)).toBe('2 episodes');
    const [seasonless] = groupDayEntries([
      episode('anilist-1', undefined, 1),
      episode('anilist-1', undefined, 2),
    ]);
    expect(groupLabel(seasonless!)).toBe('2 episodes');
  });
});
