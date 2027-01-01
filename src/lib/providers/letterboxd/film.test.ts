import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { getFilmItem } from './film';

const metadata =
  '<script type="application/ld+json">{"@type":"Movie","name":"Beast Boy: Lone Wolf","dateCreated":"2024-10-28"}</script>';

describe('incoming Letterboxd film lookup', () => {
  test('reads the film identity from the body, not a recommendation elsewhere, and its rating', async () => {
    const rated =
      '<script type="application/ld+json">{"@type":"Movie","name":"Alien","duration":"PT1H57M","aggregateRating":{"bestRating":5,"reviewCount":449170,"@type":"AggregateRating","ratingValue":4.24,"ratingCount":4553659,"worstRating":0.5}}</script>';
    const item = await Effect.runPromise(
      getFilmItem(
        {
          tmdb: null,
          fetch: async (url) => {
            expect(String(url)).toBe('https://letterboxd.com/film/alien/');
            return new Response(
              `<body class="film backdropped" data-type="film" data-tmdb-type="movie" data-tmdb-id="348"><div data-tmdb-id="999"></div>${rated}</body>`,
            );
          },
        },
        'alien',
      ),
    );
    expect(item?.id).toBe('letterboxd-alien');
    expect(item?.externalIds).toEqual({ letterboxd: 'alien', tmdb: 348 });
    expect(item?.runtime).toBe(117);
    expect(item?.ratings).toEqual([
      { source: 'letterboxd', value: 4.24, scale: 5, votes: 4553659 },
    ]);
  });

  test.each([
    ['PT29M', 29],
    ['PT2H', 120],
    ['PT', undefined],
    ['2h', undefined],
  ])('reads the runtime %s as %p minutes', async (duration, minutes) => {
    const item = await Effect.runPromise(
      getFilmItem(
        {
          tmdb: null,
          fetch: async () =>
            new Response(
              `<script type="application/ld+json">{"@type":"Movie","name":"La Jetée","duration":"${duration}"}</script>`,
            ),
        },
        'la-jetee',
      ),
    );
    expect(item?.runtime).toBe(minutes);
  });

  test('a missing film is a lookup miss, failed pages and unsafe slugs fail tagged', async () => {
    expect(
      await Effect.runPromise(
        getFilmItem(
          { tmdb: null, fetch: async () => new Response('', { status: 404 }) },
          'missing',
        ),
      ),
    ).toBeNull();

    const cases = [
      [200, '<html>Just a moment...</html>', 'ProviderDecodeError'],
      [429, '', 'ProviderRateLimitError'],
      [500, '', 'ProviderNetworkError'],
    ] as const;
    for (const [status, html, tag] of cases) {
      const error = await Effect.runPromise(
        Effect.flip(
          getFilmItem({ tmdb: null, fetch: async () => new Response(html, { status }) }, 'alien'),
        ),
      );
      expect(error._tag).toBe(tag);
    }

    const unsafe = await Effect.runPromise(
      Effect.flip(
        getFilmItem(
          {
            tmdb: null,
            fetch: async () => {
              throw new Error('must not fetch');
            },
          },
          '../sign-in',
        ),
      ),
    );
    expect(unsafe._tag).toBe('ProviderDecodeError');
  });

  test('an exact movie match wins; TV matches need a unique exact title and year', async () => {
    const movieMatch = await Effect.runPromise(
      getFilmItem(
        {
          fetch: async () => new Response(metadata),
          tmdb: {
            token: 'test',
            fetch: async (url) => {
              expect(String(url)).toContain('/search/movie');
              return new Response(
                JSON.stringify({
                  results: [{ id: 7, title: 'Beast Boy: Lone Wolf', release_date: '2024-10-28' }],
                }),
              );
            },
          },
        },
        'beast-boy-lone-wolf',
      ),
    );
    expect(movieMatch?.externalIds.tmdb).toBe(7);
    expect(movieMatch?.tmdbTvVariant).toBeUndefined();

    const cases = [
      [
        [
          {
            id: 228880,
            media_type: 'tv',
            name: 'Beast Boy: Lone Wolf',
            first_air_date: '2024-10-28',
          },
        ],
        228880,
      ],
      [
        [{ id: 1, media_type: 'tv', name: 'Beast Boy: Lone Wolf', first_air_date: '2023-10-28' }],
        undefined,
      ],
      [[{ id: 1, media_type: 'tv', name: 'Other Show', first_air_date: '2024-10-28' }], undefined],
      [
        [
          { id: 1, media_type: 'tv', name: 'Beast Boy: Lone Wolf', first_air_date: '2024-10-28' },
          { id: 2, media_type: 'tv', name: 'Beast Boy: Lone Wolf', first_air_date: '2024-01-01' },
        ],
        undefined,
      ],
    ] as const;
    for (const [results, expected] of cases) {
      const item = await Effect.runPromise(
        getFilmItem(
          {
            fetch: async () =>
              new Response(`<body data-tmdb-type="movie" data-tmdb-id="">${metadata}</body>`),
            tmdb: {
              token: 'test',
              fetch: async (url) =>
                new Response(
                  JSON.stringify({
                    results: String(url).includes('/search/movie') ? [] : results,
                  }),
                ),
            },
          },
          'beast-boy-lone-wolf',
        ),
      );
      expect(item?.tmdbTvVariant).toBe(expected);
      expect(item?.externalIds).toEqual({ letterboxd: 'beast-boy-lone-wolf' });
      expect(item?.type).toBe('MOVIE');
    }
  });
});

describe('Letterboxd poster recovery', () => {
  test('uses the canonical portrait upload and rejects missing or untrusted poster metadata', async () => {
    const poster =
      'https://a.ltrbxd.com/resized/sm/upload/3x/qu/ti/2g/nITg6iRWo3CVWJEnhV4AiD3ukfx-0-600-0-900-crop.jpg?v=d394e337a5';
    const result = await Effect.runPromise(
      getFilmItem(
        {
          tmdb: null,
          fetch: async (url) => {
            expect(String(url)).toBe('https://letterboxd.com/film/onibaba/');
            return new Response(`<meta property="og:image" content="https://a.ltrbxd.com/landscape.jpg">
          <script type="application/ld+json">{"@type":"WebSite","image":"https://a.ltrbxd.com/logo.jpg"}</script>
          <script type="application/ld+json">
          /* <![CDATA[ */
          {"image":"${poster}","@type":"Movie","name":"Onibaba"}
          /* ]]> */
          </script>`);
          },
        },
        'onibaba',
      ),
    );
    expect(result?.coverImage).toBe(poster);

    for (const html of [
      '<html>No poster</html>',
      '<script type="application/ld+json">not JSON</script>',
      '<script type="application/ld+json">{"@type":"Movie","name":"Onibaba","image":"https://evil.test/poster.jpg"}</script>',
    ]) {
      const item = await Effect.runPromise(
        getFilmItem({ tmdb: null, fetch: async () => new Response(html) }, 'onibaba').pipe(
          Effect.orElseSucceed(() => null),
        ),
      );
      expect(item?.coverImage || null).toBeNull();
    }
  });
});
