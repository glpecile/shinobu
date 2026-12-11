import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { HttpFetch } from '@/lib/http/types';
import { getAnimeEpisodes } from './episodes';

function mockFetch(response: unknown): HttpFetch {
  return async () =>
    ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => response,
    }) as Awaited<ReturnType<HttpFetch>>;
}

const DEPS = {
  fetch: mockFetch({}),
  tokens: { get: () => null, set: () => {}, clear: () => {} },
};

const episodesFor = (Media: unknown) =>
  Effect.runPromise(
    getAnimeEpisodes({ ...DEPS, fetch: mockFetch({ data: { Media } }) }, { mediaId: 1 }),
  );

describe('getAnimeEpisodes', () => {
  test('follows airing pageInfo so episodes beyond the connection cap retain their dates', async () => {
    let calls = 0;
    const fetch: HttpFetch = async (_url, init) => {
      calls++;
      const page = JSON.parse(String(init?.body)).variables.page ?? 1;
      return Response.json({
        data: {
          Media: {
            episodes: 26,
            duration: 24,
            streamingEpisodes: [],
            airingSchedule: {
              pageInfo: { hasNextPage: page === 1 },
              edges:
                page === 1
                  ? [{ node: { episode: 1, airingAt: 1_000_000_000 } }]
                  : [{ node: { episode: 26, airingAt: 1_000_086_400 } }],
            },
          },
        },
      });
    };
    const season = await Effect.runPromise(getAnimeEpisodes({ ...DEPS, fetch }, { mediaId: 1 }));
    expect(calls).toBe(2);
    expect(season.episodes[0].firstAired).toBe(new Date(1_000_000_000 * 1000).toISOString());
    expect(season.episodes[25].firstAired).toBe(new Date(1_000_086_400 * 1000).toISOString());
  });
  test('builds episodes from streaming titles, the airing schedule and release dates', async () => {
    const season = await episodesFor({
      episodes: 2,
      duration: 24,
      airingSchedule: {
        edges: [
          { node: { episode: 1, airingAt: 1_000_000_000 } },
          { node: { episode: 2, airingAt: 1_000_086_400 } },
        ],
      },
      streamingEpisodes: [
        {
          title: 'Episode 2 - The Second Case',
          thumbnail: 'https://img/2.jpg',
        },
        { title: 'Episode 1 - The First Case', thumbnail: 'https://img/1.jpg' },
        {
          title: 'Episode 2 - The Second Case',
          thumbnail: 'https://other/2.jpg',
        },
      ],
    });
    expect(season.number).toBe(1);
    expect(season.title).toBe('Episodes');
    expect(season.episodes).toHaveLength(2);
    expect(season.episodes[0]).toMatchObject({
      number: 1,
      title: 'Episode 1 - The First Case',
      runtime: 24,
      firstAired: new Date(1_000_000_000 * 1000).toISOString(),
    });
    expect(season.episodes[1]).toMatchObject({
      number: 2,
      title: 'Episode 2 - The Second Case',
      runtime: 24,
      firstAired: new Date(1_000_086_400 * 1000).toISOString(),
    });

    const unnumbered = await episodesFor({
      episodes: 1,
      duration: null,
      airingSchedule: { edges: [] },
      streamingEpisodes: [{ title: 'Unnumbered title', thumbnail: '' }],
    });
    expect(unnumbered.episodes).toHaveLength(1);
    expect(unnumbered.episodes[0].title).toBe('Episode 1');
    expect(unnumbered.episodes[0].runtime).toBeUndefined();
    expect(unnumbered.episodes[0].firstAired).toBeUndefined();

    const ongoing = await episodesFor({
      episodes: null,
      duration: 24,
      airingSchedule: {
        edges: [
          { node: { episode: 1, airingAt: 1_000_000_000 } },
          { node: { episode: 2, airingAt: 1_000_086_400 } },
          { node: { episode: 3, airingAt: 1_000_172_800 } },
        ],
      },
      streamingEpisodes: null,
    });
    expect(ongoing.episodes.map((episode) => episode.number)).toEqual([1, 2, 3]);

    const singleDay = await episodesFor({
      episodes: 3,
      duration: 27,
      streamingEpisodes: null,
      status: 'FINISHED',
      startDate: { year: 2026, month: 1, day: 15 },
      endDate: { year: 2026, month: 1, day: 15 },
      airingSchedule: {
        edges: [{ node: { episode: 1, airingAt: 1_768_464_000 } }],
      },
    });
    expect(singleDay.episodes.map((episode) => episode.firstAired)).toEqual([
      new Date(1_768_464_000 * 1000).toISOString(),
      '2026-01-15',
      '2026-01-15',
    ]);

    expect((await episodesFor(null)).episodes).toHaveLength(0);
  });
});
