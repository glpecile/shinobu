import { expect, test } from 'bun:test';
import {
  alignedPrefix,
  anilistTruth,
  canonicalPlace,
  continuationPlace,
  entryMappingProven,
  entryTruth,
  tableOffset,
  verdict,
} from './log-plan-oracle';
import fixture from '@/features/log-media/hard-franchises.fixture.json';
import { failures, readOnlyFetch, requests } from './log-plan-live';

const day = (n: number) => Date.UTC(2026, 9, 1 + n * 7);
const schedule = {
  episodes: 3,
  airing: [1, 2, 3].map((episode) => ({ episode, airingAt: day(episode) / 1000 })),
};
const rows = [1, 2, 3].map((episode) => ({
  episode,
  type: 'episode',
  date: new Date(day(episode)).toISOString(),
}));

test('a full aired prefix proves a skip after a recap, while a partial schedule or a tied premiere does not', () => {
  const recap = { episode: 1, type: 'special', date: new Date(day(0)).toISOString() };
  expect(alignedPrefix(schedule, [recap, ...rows], day(4))).toBe(true);
  expect(
    alignedPrefix({ episodes: 1, airing: schedule.airing.slice(0, 1) }, rows.slice(0, 1), day(2)),
  ).toBe(true);
  expect(verdict(entryTruth(schedule, rows, 3), undefined, true, true)).toBe('wrong-skip');
  expect(alignedPrefix({ ...schedule, airing: schedule.airing.slice(1) }, rows, day(4))).toBe(
    false,
  );
  const tied = [...rows, { ...recap, date: rows[0].date }];
  expect(entryTruth(schedule, tied, 1)).toBeUndefined();
  expect(alignedPrefix(schedule, tied, day(4))).toBe(false);
  expect(verdict(undefined, undefined, true, false)).toBe('safe-skip');
  const daily = {
    episodes: 2,
    airing: [
      { episode: 1, airingAt: day(1) / 1000 },
      { episode: 2, airingAt: day(1) / 1000 + 86400 },
    ],
  };
  expect(entryTruth(daily, rows.slice(0, 1), 2)).toBeUndefined();
  expect(verdict(3, [2], false, false)).toBe('wrong-number');
  expect(verdict(3, [3, 4], false, true)).toBe('wrong-number');
});

test('a prologue consumes an AniList episode and cannot be sent as Simkl regular episode one', () => {
  const table = {
    S1: { seasonNumber: 0, episodeNumber: 1, airDate: new Date(day(1)).toISOString() },
    '1': {
      seasonNumber: 2,
      episodeNumber: 1,
      absoluteEpisodeNumber: 26,
      airDate: new Date(day(2)).toISOString(),
    },
    '2': {
      seasonNumber: 2,
      episodeNumber: 2,
      absoluteEpisodeNumber: 27,
      airDate: new Date(day(3)).toISOString(),
    },
  };
  const offset = tableOffset(schedule, table);
  expect(offset).toBe(1);
  const undatedPremiere = { ...table, '1': { ...table['1'], airDate: null } };
  expect(tableOffset({ ...schedule, episodes: null }, undatedPremiere)).toBeUndefined();
  expect(
    canonicalPlace(
      {
        '1': { seasonNumber: 2, episodeNumber: 1, absoluteEpisodeNumber: 11 },
        '2': { seasonNumber: 2, episodeNumber: 2, absoluteEpisodeNumber: 13 },
      },
      0,
      2,
      [{ season: 1, episodeCount: 30 }],
    ),
  ).toBeUndefined();
  const prequel = {
    '1': { seasonNumber: 1, episodeNumber: 11, absoluteEpisodeNumber: 11 },
    '2': { seasonNumber: 1, episodeNumber: 12, absoluteEpisodeNumber: 12 },
  };
  expect(
    continuationPlace(prequel, 2, 1, [
      { season: 1, episodeCount: 12 },
      { season: 2, episodeCount: 12 },
    ]),
  ).toBeUndefined();
  expect(continuationPlace(prequel, 2, 1, [{ season: 1, episodeCount: 24 }])).toEqual({
    season: 1,
    number: 13,
  });
  expect(
    continuationPlace({ '2': prequel['2'] }, 2, 1, [{ season: 1, episodeCount: 24 }]),
  ).toBeUndefined();
  const mushoku = fixture.franchises
    .find((f) => f.name === 'Mushoku Tensei')!
    .cours.find((c) => c.anilist === 146065)!;
  if (!('simklEpisodes' in mushoku)) throw new Error('Mushoku Simkl rows are missing');
  expect(tableOffset(mushoku, mushoku.zipEpisodes)).toBe(1);
  expect(
    verdict(
      entryTruth(mushoku, mushoku.simklEpisodes!, 13),
      [12],
      true,
      entryMappingProven(mushoku, mushoku.zipEpisodes, mushoku.simklEpisodes!, 13, day(4)),
    ),
  ).toBe('wrong-skip');
  expect(
    canonicalPlace(table, offset, 2, [
      { season: 1, episodeCount: 23 },
      { season: 2, episodeCount: 12 },
    ]),
  ).toEqual({ season: 2, number: 1 });
  const oneSeason = [{ season: 1, episodeCount: 24 }];
  const row = (episodeNumber: number) => ({ seasonNumber: 1, episodeNumber });
  expect(canonicalPlace({ '1': row(1), '2': row(2) }, 0, 1, oneSeason)).toEqual({
    season: 1,
    number: 1,
  });
  expect(canonicalPlace({ '1': row(1), '2': row(2), '4': row(4) }, 0, 1, oneSeason)).toBe(
    undefined,
  );
  expect(canonicalPlace({ '1': row(1), '2': row(3) }, 0, 1, oneSeason)).toBeUndefined();
  const devils = fixture.franchises.find((f) => f.name === "Devils' Crest")!.cours[0];
  if (!('simklEpisodes' in devils)) throw new Error('Devils Simkl rows are missing');
  expect(anilistTruth(devils, devils.simklEpisodes!, 1)).toBeUndefined();
  expect(anilistTruth(devils, devils.simklEpisodes!, 7)).toBe(7);
  expect(entryMappingProven(devils, {}, devils.simklEpisodes!, 7, day(20))).toBe(true);
  expect(verdict('special', [1], false, true)).toBe('wrong-number');
  expect(verdict('special', undefined, true, true)).toBe('safe-skip');
});

test('the live transport blocks mutations, account reads, tokens and unknown hosts before network access', async () => {
  for (const [url, init] of [
    [
      'https://graphql.anilist.co',
      {
        method: 'POST',
        body: JSON.stringify({ query: 'mutation { SaveMediaListEntry(mediaId: 213805) { id } }' }),
      },
    ],
    ['https://api.hardcover.app/v1/graphql', { method: 'POST', body: '{}' }],
    ['https://api.simkl.com/sync/history', { method: 'POST', body: '{}' }],
    ['https://api.simkl.com/sync/all-items', {}],
    ['https://api.simkl.com/tv/3173582', { headers: { Authorization: 'Bearer account-token' } }],
    ['https://example.com', {}],
  ] as const)
    await expect(readOnlyFetch(url, init)).rejects.toThrow('Blocked');
  expect(requests.size).toBe(0);
  expect(failures).toHaveLength(6);
});
