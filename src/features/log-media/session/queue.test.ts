import { describe, expect, test } from 'bun:test';

import type { UpNextEpisodeEntry } from '@/features/up-next/types';
import type { NormalizedMediaItem } from '@/types/media';

import {
  airedAnimeEpisodes,
  catchUpEpisodeCode,
  catchUpQueue,
  catalogueCatchUpQueue,
} from './queue';

const item = (extra: Partial<NormalizedMediaItem> = {}): NormalizedMediaItem => ({
  id: 'x-1',
  title: 'Show',
  coverImage: '',
  type: 'TV',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-09-01T00:00:00.000Z',
  externalIds: {},
  ...extra,
});

function entry(
  overrides: Partial<UpNextEpisodeEntry> & {
    episode: UpNextEpisodeEntry['episode'];
  },
): UpNextEpisodeEntry {
  return {
    kind: 'episode',
    id: 'e',
    item: item(),
    status: 'aired',
    source: 'anilist',
    ...overrides,
  };
}

describe('catchUpQueue', () => {
  test('a partial anime schedule does not infer that undated future episodes have aired', () => {
    const episodes = [
      { number: 1, title: 'One', firstAired: '2020-01-01T00:00:00Z' },
      { number: 2, title: 'Two' },
      { number: 3, title: 'Three', firstAired: '2099-01-01T00:00:00Z' },
    ];
    const anime = item({ type: 'ANIME', year: 2020 });
    expect(airedAnimeEpisodes(anime, episodes, null).map((episode) => episode.number)).toEqual([1]);
    expect(airedAnimeEpisodes(anime, episodes, 2).map((episode) => episode.number)).toEqual([1, 2]);
    const undated = episodes.map(({ number, title }) => ({ number, title }));
    expect(airedAnimeEpisodes(anime, undated, null)).toEqual(undated);
    expect(airedAnimeEpisodes(item(), undated, null)).toEqual([]);
  });

  test('detail-page queues start at the requested episode, keep its numbering domain and skip specials', () => {
    expect(
      catalogueCatchUpQueue({ season: 1, number: 3 }, [
        { season: 2, number: 2 },
        { season: 0, number: 4 },
        { season: 1, number: 1 },
        { season: 2, number: 1 },
        { season: 1, number: 3 },
      ]),
    ).toEqual([
      { season: 1, number: 3 },
      { season: 2, number: 1 },
      { season: 2, number: 2 },
    ]);
    expect(catalogueCatchUpQueue({ season: 0, number: 1 }, [{ season: 1, number: 1 }])).toEqual([
      { season: 0, number: 1 },
    ]);
    expect(
      catalogueCatchUpQueue({ number: 3 }, [
        { number: 6 },
        { number: 2 },
        { number: 3 },
        { number: 4 },
      ]),
    ).toEqual([{ number: 3 }, { number: 4 }, { number: 6 }]);
    expect(catalogueCatchUpQueue({ number: 3 }, [])).toEqual([{ number: 3 }]);
  });

  test('anime queues count up from the pointer, skip watched gaps and stop at the aired count', () => {
    {
      const one = entry({
        episode: { number: 3, title: 'T' },
        episodesBehind: 1,
      });
      expect(catchUpQueue(one, {})).toEqual([{ number: 3, title: 'T' }]);
      const unknown = entry({ episode: { season: 2, number: 3 } });
      expect(catchUpQueue(unknown, {})).toEqual([{ season: 2, number: 3 }]);
    }
    {
      const e = entry({ episode: { number: 3 }, episodesBehind: 4 });
      expect(catchUpQueue(e, {})).toEqual([
        { number: 3 },
        { number: 4 },
        { number: 5 },
        { number: 6 },
      ]);
    }
    {
      const e = entry({
        source: 'simkl',
        item: item({ totalEpisodes: 8 }),
        episode: { number: 3 },
        episodesBehind: 3,
      });
      const simkl = {
        watchedKeys: new Set(['1-1', '1-2', '1-4']),
        notAiredEpisodes: 2,
      };
      expect(catchUpQueue(e, { simkl })).toEqual([{ number: 3 }, { number: 5 }, { number: 6 }]);
      const deep = entry({ ...e, episodesBehind: 5 });
      expect(catchUpQueue(deep, { simkl })).toEqual([{ number: 3 }, { number: 5 }, { number: 6 }]);
    }
    expect(catchUpEpisodeCode({ number: 4 })).toBe('episode 4');
    expect(catchUpEpisodeCode({ season: 2, number: 4 })).toBe('S2E4');
  });

  describe('Trakt', () => {
    const airedEpisodes = [
      { season: 0, number: 1 },
      { season: 1, number: 1 },
      { season: 1, number: 2 },
      { season: 1, number: 3 },
      { season: 2, number: 1 },
      { season: 2, number: 2 },
    ];

    test('walks the aired list from the pointer, minus completed and specials, else the layout', () => {
      {
        const e = entry({
          source: 'trakt',
          episode: { season: 1, number: 3, title: 'Three' },
          episodesBehind: 3,
        });
        const trakt = { airedEpisodes, watchedKeys: new Set(['1-1', '1-2']) };
        expect(catchUpQueue(e, { trakt })).toEqual([
          { season: 1, number: 3, title: 'Three' },
          { season: 2, number: 1 },
          { season: 2, number: 2 },
        ]);
      }
      {
        const e = entry({
          source: 'trakt',
          episode: { season: 1, number: 2 },
          episodesBehind: 9,
        });
        const trakt = { airedEpisodes, watchedKeys: new Set(['1-1', '2-1']) };
        expect(catchUpQueue(e, { trakt })).toEqual([
          { season: 1, number: 2 },
          { season: 1, number: 3 },
          { season: 2, number: 2 },
        ]);
      }
      {
        const e = entry({
          source: 'trakt',
          episode: { season: 3, number: 1 },
          episodesBehind: 4,
        });
        const trakt = { airedEpisodes, watchedKeys: new Set<string>() };
        expect(catchUpQueue(e, { trakt })).toEqual([{ season: 3, number: 1 }]);
      }
      {
        const e = entry({
          source: 'trakt',
          episode: { season: 1, number: 3 },
          episodesBehind: 2,
        });
        const trakt = { watchedKeys: new Set<string>() };
        const layout = [
          { season: 1, episodeCount: 3 },
          { season: 2, episodeCount: 2 },
        ];
        expect(catchUpQueue(e, { trakt, layout })).toEqual([
          { season: 1, number: 3 },
          { season: 2, number: 1 },
        ]);
        expect(catchUpQueue(e, { trakt })).toEqual([{ season: 1, number: 3 }]);
      }
    });
  });

  describe('Simkl TV (season layout)', () => {
    const layout = [
      { season: 0, episodeCount: 4 },
      { season: 2, episodeCount: 2 },
      { season: 1, episodeCount: 3 },
    ];

    test('walks the season layout from the pointer, skipping watched, capped by aired count and layout end', () => {
      {
        const e = entry({
          source: 'simkl',
          episode: { season: 1, number: 2 },
          episodesBehind: 3,
        });
        const simkl = { watchedKeys: new Set(['1-1', '1-3']) };
        expect(catchUpQueue(e, { layout, simkl })).toEqual([
          { season: 1, number: 2 },
          { season: 2, number: 1 },
          { season: 2, number: 2 },
        ]);
      }
      {
        const e = entry({
          source: 'simkl',
          item: item({ totalEpisodes: 5 }),
          episode: { season: 1, number: 2 },
          episodesBehind: 4,
        });
        const simkl = { watchedKeys: new Set<string>(), notAiredEpisodes: 1 };
        expect(catchUpQueue(e, { layout, simkl })).toEqual([
          { season: 1, number: 2 },
          { season: 1, number: 3 },
          { season: 2, number: 1 },
        ]);
      }
      {
        const e = entry({
          source: 'simkl',
          episode: { season: 1, number: 2 },
          episodesBehind: 3,
        });
        expect(catchUpQueue(e, {})).toEqual([{ season: 1, number: 2 }]);
        const s4 = entry({
          source: 'simkl',
          episode: { season: 4, number: 1 },
          episodesBehind: 3,
        });
        expect(catchUpQueue(s4, { layout })).toEqual([{ season: 4, number: 1 }]);
      }
      {
        const e = entry({
          source: 'simkl',
          episode: { season: 2, number: 1 },
          episodesBehind: 6,
        });
        expect(catchUpQueue(e, { layout, simkl: { watchedKeys: new Set() } })).toEqual([
          { season: 2, number: 1 },
          { season: 2, number: 2 },
        ]);
      }
    });
  });
});
