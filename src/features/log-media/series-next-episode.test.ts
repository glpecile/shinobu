import { expect, test } from 'bun:test';

import {
  firstUnairedEpisode,
  nextEpisodeFromProgress,
  nextEpisodeFromSimklEntry,
  simklAnimeEpisodeAired,
  unairedEpisodeLabel,
} from './series-next-episode';

const NO_WATCHED = new Set<string>();

test('nextEpisodeFromProgress names the next episode, a rewatch, or the unaired state', () => {
  expect(
    nextEpisodeFromProgress({
      watchedKeys: NO_WATCHED,
      nextEpisode: {
        season: 2,
        number: 5,
        title: 'The One With The Thing',
        firstAired: '2020-01-01T00:00:00.000Z',
      },
    }),
  ).toEqual({
    season: 2,
    number: 5,
    title: 'The One With The Thing',
    aired: true,
    firstAired: '2020-01-01T00:00:00.000Z',
    rewatch: false,
    unaired: false,
  });
  expect(
    nextEpisodeFromProgress({
      watchedKeys: NO_WATCHED,
      nextEpisode: {
        season: 1,
        number: 4,
        firstAired: '2099-01-01T00:00:00.000Z',
      },
    }),
  ).toEqual({
    season: 1,
    number: 4,
    aired: false,
    firstAired: '2099-01-01T00:00:00.000Z',
    rewatch: false,
    unaired: false,
  });
  expect(nextEpisodeFromProgress({ watchedKeys: NO_WATCHED, aired: 12 })).toEqual({
    season: 1,
    number: 1,
    aired: true,
    rewatch: true,
    unaired: false,
  });
  expect(nextEpisodeFromProgress({ watchedKeys: NO_WATCHED, aired: 0 })).toEqual({
    season: 1,
    number: 1,
    aired: false,
    rewatch: false,
    unaired: true,
  });
  const noCount = nextEpisodeFromProgress({ watchedKeys: NO_WATCHED });
  expect(noCount.rewatch).toBe(true);
  expect(noCount.unaired).toBe(false);
  const nullDate = nextEpisodeFromProgress({
    watchedKeys: NO_WATCHED,
    aired: 0,
    nextEpisode: { season: 1, number: 1, firstAired: null },
  });
  expect(nullDate.aired).toBe(true);
  expect(nullDate.unaired).toBe(false);
});

const freshItem = { currentProgress: 0, totalEpisodes: 20 };
const midItem = { currentProgress: 10, totalEpisodes: 20 };
const doneItem = { currentProgress: 20, totalEpisodes: 20 };
const S1E1 = {
  season: 1,
  number: 1,
  aired: true,
  rewatch: false,
  unaired: false,
};
const REWATCH = { ...S1E1, rewatch: true };

test('nextEpisodeFromSimklEntry follows the watching pointer and its air date', () => {
  expect(
    nextEpisodeFromSimklEntry(midItem, {
      nextToWatch: {
        season: 1,
        episode: 11,
        title: 'The Night of the Hunters',
        date: '2020-01-01T00:00:00Z',
      },
    }),
  ).toEqual({
    season: 1,
    number: 11,
    title: 'The Night of the Hunters',
    aired: true,
    firstAired: '2020-01-01T00:00:00Z',
    rewatch: false,
    unaired: false,
  });
  expect(
    nextEpisodeFromSimklEntry(midItem, {
      nextToWatch: { season: 1, episode: 11, date: '2099-01-01T00:00:00Z' },
    })?.aired,
  ).toBe(false);
  expect(
    nextEpisodeFromSimklEntry(midItem, {
      nextToWatch: { season: 2, episode: 1, date: null },
    })?.aired,
  ).toBe(true);
  expect(
    nextEpisodeFromSimklEntry(midItem, {
      nextToWatch: { episode: 11, date: null },
    }),
  ).toBeNull();
});

test('nextEpisodeFromSimklEntry without a pointer: fresh start, rewatch, unaired or unnameable', () => {
  expect(nextEpisodeFromSimklEntry(doneItem, { notAiredEpisodes: 0 })).toEqual(REWATCH);
  expect(nextEpisodeFromSimklEntry(midItem, { notAiredEpisodes: 0 })).toBeNull();
  expect(nextEpisodeFromSimklEntry(freshItem, null)).toEqual(S1E1);
  const premiere = nextEpisodeFromSimklEntry({ ...freshItem, releaseDate: '2999-09-22' }, null);
  expect(premiere?.aired).toBe(false);
  expect(premiere?.firstAired).toBe('2999-09-22');
  expect(nextEpisodeFromSimklEntry(doneItem, null)).toEqual(REWATCH);
  expect(
    nextEpisodeFromSimklEntry({ currentProgress: 0, totalEpisodes: 8 }, { notAiredEpisodes: 8 }),
  ).toEqual({
    season: 1,
    number: 1,
    aired: false,
    rewatch: false,
    unaired: true,
  });
  const noCount = nextEpisodeFromSimklEntry(doneItem, {});
  expect(noCount?.rewatch).toBe(true);
  expect(noCount?.unaired).toBe(false);
  expect(
    nextEpisodeFromSimklEntry({ currentProgress: 3, totalEpisodes: null }, { notAiredEpisodes: 8 })
      ?.rewatch,
  ).toBe(true);
  expect(nextEpisodeFromSimklEntry(midItem, null)).toBeNull();
});

const now = new Date(2026, 8, 12, 14, 0);

test('simklAnimeEpisodeAired trusts watched progress, then counts, then the pointer', () => {
  expect(simklAnimeEpisodeAired(1, { currentProgress: 10, totalEpisodes: 10 }, {})).toBe(true);
  const counted = { currentProgress: 5, totalEpisodes: 12 };
  expect(simklAnimeEpisodeAired(6, counted, { notAiredEpisodes: 6 })).toBe(true);
  expect(simklAnimeEpisodeAired(6, counted, { notAiredEpisodes: 7 })).toBe(false);
  const uncounted = { currentProgress: 5, totalEpisodes: null };
  expect(
    simklAnimeEpisodeAired(6, uncounted, {
      nextToWatch: { episode: 6, date: null },
    }),
  ).toBe(true);
  expect(
    simklAnimeEpisodeAired(
      6,
      uncounted,
      { nextToWatch: { episode: 6, date: '2026-09-20T15:00:00+09:00' } },
      now,
    ),
  ).toBe(false);
  expect(simklAnimeEpisodeAired(6, uncounted, {})).toBe(false);
});

test('firstUnairedEpisode names the first regular episode still to air', () => {
  const episodes = [
    { number: 1, title: 'One', firstAired: '2026-08-15T01:00:00.000Z' },
    { number: 4, title: 'Four', firstAired: '2026-09-05T01:00:00.000Z' },
    { number: 5, title: 'Five', firstAired: '2026-09-15T01:00:00.000Z' },
    { number: 6, title: 'Six', firstAired: '2026-09-22T01:00:00.000Z' },
  ];
  const aired = episodes.slice(0, 2);
  expect(firstUnairedEpisode([{ number: 1, title: 'Season 1', episodes }], now)).toEqual({
    season: 1,
    number: 5,
    firstAired: '2026-09-15T01:00:00.000Z',
  });
  expect(firstUnairedEpisode([{ number: 1, title: 'Season 1', episodes: aired }], now)).toBeNull();
  expect(firstUnairedEpisode(undefined, now)).toBeNull();
  expect(
    firstUnairedEpisode(
      [
        {
          number: 0,
          title: 'Specials',
          episodes: [{ number: 1, title: 'Extra' }],
        },
        { number: 1, title: 'Season 1', episodes: aired },
      ],
      now,
    ),
  ).toBeNull();
  expect(
    firstUnairedEpisode(
      [
        {
          number: 2,
          title: 'Season 2',
          episodes: [{ number: 1, title: 'Announced' }],
        },
      ],
      now,
    ),
  ).toEqual({ season: 2, number: 1 });
});

test('unairedEpisodeLabel counts down in local days or falls back to the plain line', () => {
  expect(unairedEpisodeLabel('S1E5', '2026-09-15T01:00:00.000Z', now)).toBe('S1E5 airs in 3 days');
  expect(unairedEpisodeLabel('Episode 11', '2026-09-13', now)).toBe('Episode 11 airs tomorrow');
  expect(unairedEpisodeLabel('S1E5', '2026-09-12T23:00:00.000Z', now)).toBe('S1E5 airs today');
  expect(unairedEpisodeLabel('Episode 11', undefined, now)).toBe('Episode 11 hasn’t aired yet');
  expect(unairedEpisodeLabel('Episode 11', 'not a date', now)).toBe('Episode 11 hasn’t aired yet');
  expect(unairedEpisodeLabel('S1E5', '2026-09-01', now)).toBe('S1E5 hasn’t aired yet');
});
