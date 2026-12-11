import { describe, expect, mock, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { TokenStore } from '@/lib/providers/token-store';
import type { MediaDetailsDeps } from './media-details';

// The Hardcover leg's auth module keeps its PKCE flow in MMKV.
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({ getString: () => undefined, set: () => {}, remove: () => {} }),
}));

const { getMediaDetails, tmdbKindFor } = await import('./media-details');

const tokens: TokenStore = { get: () => null, set: () => {}, clear: () => {} };
const hardcoverTokens: TokenStore = {
  get: () => ({ accessToken: 'at' }),
  set: () => {},
  clear: () => {},
};

function fakeFetch(routes: Array<[match: string, body: unknown, status?: number]>) {
  return (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    const hit = routes.find(([match]) => url.includes(match));
    if (hit == null) return Promise.resolve(new Response('{}', { status: 404 }));
    return Promise.resolve(
      new Response(JSON.stringify(hit[1]), {
        status: hit[2] ?? 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
  };
}

function deps(
  routes: Array<[string, unknown, number?]>,
  options: { tmdb?: boolean; trakt?: boolean } = {},
): MediaDetailsDeps {
  const fetch = fakeFetch(routes);
  return {
    tmdb: options.tmdb === false ? null : { fetch, token: 'test-token' },
    trakt:
      options.trakt === false ? null : { fetch, tokens, clientId: 'cid', clientSecret: 'secret' },
    anilist: { fetch, tokens },
    hardcover: { fetch, tokens: hardcoverTokens, clientId: 'cid', refreshLock: (run) => run() },
  };
}

const TMDB_MOVIE = [
  '/movie/603',
  {
    id: 603,
    title: 'The Matrix',
    release_date: '1999-03-30',
    credits: {
      cast: [{ id: 6384, name: 'Keanu Reeves', character: 'Neo', order: 0 }],
    },
    production_companies: [{ id: 79, name: 'Village Roadshow Pictures' }],
  },
] satisfies [string, unknown];

const TRAKT_PEOPLE = [
  '/movies/1/people',
  { cast: [{ character: 'Neo', person: { name: 'Keanu Reeves', ids: { trakt: 9 } } }] },
] satisfies [string, unknown];

const TRAKT_STUDIOS = [
  '/movies/1/studios',
  [{ name: 'Village Roadshow Pictures', ids: { trakt: 4, tmdb: 79 } }],
] satisfies [string, unknown];

const ANILIST_CREDITS = [
  'graphql',
  {
    data: {
      Media: {
        characters: {
          edges: [
            {
              node: { name: { full: 'Maomao' } },
              voiceActors: [
                { id: 7, name: { full: 'Aoi Yuki' }, image: { large: 'https://img/aoi.jpg' } },
              ],
            },
          ],
        },
        staff: { edges: [] },
        studios: { nodes: [{ id: 5, name: 'TOHO animation STUDIO' }] },
      },
    },
  },
] satisfies [string, unknown];

describe('tmdbKindFor', () => {
  test('maps types with the isFilm edge case', () => {
    expect(tmdbKindFor('MOVIE')).toBe('movie');
    expect(tmdbKindFor('TV')).toBe('tv');
    expect(tmdbKindFor('ANIME')).toBe('tv');
    expect(tmdbKindFor('ANIME', true)).toBe('movie');
    expect(tmdbKindFor('MANGA')).toBeNull();
  });
});

describe('getMediaDetails', () => {
  test('a Letterboxd TV variant supplies credits without movie write IDs or episode totals', async () => {
    const result = await Effect.runPromise(
      getMediaDetails(
        deps([
          [
            '/tv/228880',
            {
              id: 228880,
              name: 'Beast Boy: Lone Wolf',
              overview: 'Solo adventures',
              number_of_episodes: 10,
              external_ids: { imdb_id: 'tt123' },
              aggregate_credits: {
                cast: [{ id: 1, name: 'Greg Cipes', roles: [{ character: 'Beast Boy' }] }],
              },
            },
          ],
        ]),
        { type: 'MOVIE', tmdbTvVariant: 228880 },
      ),
    );
    expect(result.catalogue?.overview).toBe('Solo adventures');
    expect(result.catalogue?.externalIds).toEqual({});
    expect(result.catalogue?.totalEpisodes).toBeUndefined();
    expect(result.cast[0]?.name).toBe('Greg Cipes');
  });
  test('serves from TMDB, falls over to Trakt, and degrades to the empty result without either', async () => {
    const matrix = { type: 'MOVIE' as const, tmdbId: 603, traktId: 1 };
    const tmdb = await Effect.runPromise(getMediaDetails(deps([TMDB_MOVIE]), matrix));
    expect(tmdb.source).toBe('tmdb');
    expect(tmdb.catalogue?.id).toBe('tmdb-movie-603');
    expect(tmdb.cast[0].tmdbId).toBe(6384);
    expect(tmdb.studios[0].id).toBe('tmdb-studio-79');

    const failover = await Effect.runPromise(
      getMediaDetails(
        deps([['/movie/603', { error: 'boom' }, 500], TRAKT_PEOPLE, TRAKT_STUDIOS]),
        matrix,
      ),
    );
    expect(failover.source).toBe('trakt');
    expect(failover.catalogue).toBeNull();
    expect(failover.cast[0].name).toBe('Keanu Reeves');
    expect(failover.studios[0].tmdbId).toBe(79);

    const tokenless = await Effect.runPromise(
      getMediaDetails(deps([TRAKT_PEOPLE, TRAKT_STUDIOS], { tmdb: false }), matrix),
    );
    expect(tokenless.source).toBe('trakt');

    const none = await Effect.runPromise(
      getMediaDetails(deps([], { tmdb: false, trakt: false }), matrix),
    );
    expect(none).toEqual({ catalogue: null, cast: [], crew: [], studios: [], source: 'none' });
  });

  test('anime without a TMDB id uses AniList credits', async () => {
    const result = await Effect.runPromise(
      getMediaDetails(deps([ANILIST_CREDITS]), { type: 'ANIME', anilistId: 42 }),
    );

    expect(result.source).toBe('anilist');
    expect(result.cast[0].name).toBe('Aoi Yuki');
    expect(result.studios[0].name).toBe('TOHO animation STUDIO');
  });

  // A stray TMDB request for a reading item would 404 the screen instead of
  // degrading to the basic view.
  test('manga and books never request TMDB; a book reads its Hardcover record', async () => {
    const requested: string[] = [];
    const trackingFetch = (input: RequestInfo | URL): Promise<Response> => {
      requested.push(String(input));
      return Promise.resolve(new Response('{}', { status: 404 }));
    };

    const result = await Effect.runPromise(
      getMediaDetails(
        {
          tmdb: { fetch: trackingFetch, token: 'test-token' },
          trakt: { fetch: trackingFetch, tokens, clientId: 'cid', clientSecret: 's' },
          anilist: { fetch: trackingFetch, tokens },
          hardcover: { fetch: trackingFetch, tokens, clientId: 'cid', refreshLock: (run) => run() },
        },
        { type: 'MANGA', anilistId: 42, tmdbId: 603 },
      ),
    );

    expect(requested.some((url) => url.includes('themoviedb'))).toBe(false);
    expect(result.source).toBe('none');
    expect(result.catalogue).toBeNull();
    requested.length = 0;

    const book = fakeFetch([
      [
        'api.hardcover.app',
        {
          data: {
            books_by_pk: {
              id: 4521,
              title: 'Hard-Boiled Wonderland and the End of the World',
              pages: 400,
              release_year: 1985,
              image: { url: 'https://assets.hardcover.app/hbw.jpg' },
              contributions: [
                { contribution: null, author: { id: 7, name: 'Haruki Murakami', image: null } },
                {
                  contribution: 'Translator',
                  author: { id: 8, name: 'Alfred Birnbaum', image: null },
                },
              ],
              featured_book_series: null,
              book_characters: [
                { only_mentioned: false, character: { id: 90, name: 'The Calcutec' } },
              ],
            },
          },
        },
      ],
    ]);
    const fetch = (input: RequestInfo | URL) => {
      requested.push(String(input));
      return book(input);
    };

    const bookResult = await Effect.runPromise(
      getMediaDetails(
        {
          tmdb: { fetch, token: 'test-token' },
          trakt: null,
          anilist: { fetch, tokens },
          hardcover: {
            fetch,
            tokens: hardcoverTokens,
            clientId: 'cid',
            refreshLock: (run) => run(),
          },
        },
        { type: 'BOOK', hardcoverId: 4521, tmdbId: 603 },
      ),
    );

    expect(requested.some((url) => url.includes('themoviedb'))).toBe(false);
    expect(bookResult.source).toBe('hardcover');
    expect(bookResult.catalogue?.totalEpisodes).toBe(400);
    expect(bookResult.crew.map((member) => [member.name, member.job])).toEqual([
      ['Haruki Murakami', 'Author'],
      ['Alfred Birnbaum', 'Translator'],
    ]);
    expect(bookResult.characters?.map((character) => character.id)).toEqual([
      'hardcover-character-90',
    ]);
    expect(bookResult.series).toBeUndefined();
  });
});
