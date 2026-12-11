import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { TmdbSearchResponse } from './normalize';
import { searchTitlesFuzzy } from './fuzzy-search';

type Hit = NonNullable<TmdbSearchResponse['results']>[number];

function movieHit(id: number, title: string, year: number): Hit {
  return { id, media_type: 'movie', title, release_date: `${year}-01-01` };
}

function endpointFetch(pages: Record<string, Hit[] | number>, requests: string[] = []) {
  return (input: RequestInfo | URL): Promise<Response> => {
    const { pathname, searchParams } = new URL(String(input));
    const key = `${pathname.split('/').at(-1)} ${searchParams.get('query')} ${searchParams.get('primary_release_year') ?? ''}`;
    requests.push(key);
    const result = pages[key] ?? [];
    return Promise.resolve(
      typeof result === 'number'
        ? new Response('', { status: result })
        : Response.json({ results: result }),
    );
  };
}

function searchFetch(results: Record<string, Hit[] | number>, requests: string[]) {
  return (input: RequestInfo | URL): Promise<Response> => {
    const query = new URL(String(input)).searchParams.get('query') ?? '';
    requests.push(query);
    const result = results[query] ?? [];
    return Promise.resolve(
      typeof result === 'number'
        ? new Response('', { status: result })
        : Response.json({ results: result }),
    );
  };
}

describe('searchTitlesFuzzy', () => {
  test('ranks folded exact titles before prefixes, substrings, and unknown aliases; ties keep TMDB order', async () => {
    const requests: string[] = [];
    const results = await Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: searchFetch(
            {
              'CAFE racer': [
                {
                  id: 1,
                  media_type: 'movie',
                  title: 'An unrelated display title',
                },
                { id: 2, media_type: 'movie', title: 'Café Racer Returns' },
                { id: 3, media_type: 'movie', title: 'The Café Racer' },
                {
                  id: 4,
                  media_type: 'movie',
                  title: 'Café—Racer',
                  release_date: '2020-01-01',
                },
                {
                  id: 5,
                  media_type: 'movie',
                  title: 'Cafe Racer',
                  release_date: '1990-01-01',
                },
              ],
            },
            requests,
          ),
        },
        { query: '  CAFE racer  ' },
      ),
    );
    expect(results.map((item) => item.externalIds.tmdb)).toEqual([4, 5, 2, 3, 1]);
    expect(requests).toHaveLength(1);
  });

  test('recovers typos from a broader candidate query', async () => {
    const cases = [
      ['breakng bad', 'bad', 'Breaking Bad'],
      ['breakinng bad', 'bad', 'Breaking Bad'],
      ['spirited awya', 'spirited', 'Spirited Away'],
      ['matrx', 'matr', 'The Matrix'],
      ['isidious', 'insidious', 'Insidious'],
      ['perfectblue', 'perfect blue', 'Perfect Blue'],
      ['pnik flody the wall', 'pink floyd the wall', 'Pink Floyd: The Wall'],
      ['the ark knight rises', 'rises the', 'The Dark Knight Rises'],
      ['saving private rain', 'saving', 'Saving Private Ryan'],
      ['attack in titan', 'titan', 'Attack on Titan'],
      ['cidde de deus', 'cidade de deus', 'Cidade de Deus'],
      ['overlord 2nd seasn', 'overlord 2nd season', 'Overlord 2nd Season'],
      ['snow cuontry 1957', 'snow country', 'Snow Country'],
    ];
    for (const [query, fallback, title] of cases) {
      const requests: string[] = [];
      const results = await Effect.runPromise(
        searchTitlesFuzzy(
          {
            token: 'test',
            fetch: searchFetch(
              {
                [fallback]: [
                  { id: 1, media_type: 'movie', title },
                  { id: 2, media_type: 'movie', title: 'Matrimony' },
                ],
              },
              requests,
            ),
          },
          { query },
        ),
      );
      expect(results.map((item) => item.title)).toEqual([title]);
      expect(requests.length).toBeLessThanOrEqual(query.endsWith('1957') ? 5 : 3);
    }
  });

  test('keeps a literal typo-shaped title first, dedupes suggestions by kind/id, and rejects unrelated supplements', async () => {
    const requests: string[] = [];
    const results = await Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: searchFetch(
            {
              'star wras': [
                {
                  id: 1,
                  media_type: 'movie',
                  title: 'Star Wras',
                  release_date: '2025-01-01',
                },
              ],
              star: [
                {
                  id: 1,
                  media_type: 'movie',
                  title: 'Do not replace the direct record',
                },
                { id: 2, media_type: 'movie', title: 'Star Wars' },
                { id: 2, media_type: 'tv', name: 'Star Wars' },
                { id: 3, media_type: 'movie', title: 'Star Trek' },
              ],
              wras: [{ id: 2, media_type: 'movie', title: 'Star Wars' }],
            },
            requests,
          ),
        },
        { query: 'star wras' },
      ),
    );
    expect(results.map((item) => [item.id, item.title])).toEqual([
      ['tmdb-movie-1', 'Star Wras'],
      ['tmdb-movie-2', 'Star Wars'],
      ['tmdb-tv-2', 'Star Wars'],
    ]);
    expect(results[0]?.year).toBe(2025);
    expect(requests).toHaveLength(3);
  });

  test('reads a trailing year as a release year, after titles that contain it', async () => {
    const pages: Record<string, Hit[]> = {
      'multi Snow Country ': [
        movieHit(1, 'Snow Country', 2022),
        movieHit(2, 'Snow Country', 1957),
        movieHit(3, 'Snow Country', 1965),
      ],
      'movie Snow Country 1957': [
        movieHit(2, 'Snow Country', 1957),
        movieHit(4, 'The Law of the Snow Country', 1957),
        movieHit(8, 'An Unrelated Film', 1957),
      ],
      'multi Blade Runner 2049 ': [
        movieHit(9, 'The Making of Blade Runner 2049', 2017),
        movieHit(10, 'Blade Runner 2049: Black Out 2022', 2017),
        movieHit(6, 'Blade Runner 2049', 2017),
      ],
      'multi Blade Runner ': [movieHit(5, 'Blade Runner', 1982), movieHit(7, 'Blade Runner', 2049)],
      'multi It ': [movieHit(11, 'In the Fade', 2017), movieHit(12, 'It', 1990)],
      'movie It 2017': [movieHit(13, 'It', 2017)],
    };
    const fetch = endpointFetch(pages);
    for (const query of ['Snow Country 1957', 'Snow Country (1957)', 'Snow Country, 1957']) {
      const items = await Effect.runPromise(searchTitlesFuzzy({ token: 'test', fetch }, { query }));
      expect(items.map((item) => item.externalIds.tmdb)).toEqual([2, 4, 1, 3, 8]);
    }
    const bladeRunner = await Effect.runPromise(
      searchTitlesFuzzy({ token: 'test', fetch }, { query: 'Blade Runner 2049' }),
    );
    expect(bladeRunner.map((item) => item.externalIds.tmdb)).toEqual([6, 10, 9, 7, 5]);

    const shortTitle = await Effect.runPromise(
      searchTitlesFuzzy({ token: 'test', fetch }, { query: 'It 2017' }),
    );
    expect(shortTitle.map((item) => item.externalIds.tmdb)).toEqual([13, 12, 11]);
  });

  test('isolates branch failures and skips year splitting for year-only or oversized queries', async () => {
    const partial = await Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: endpointFetch({
            'multi Snow Country 1957 ': 500,
            'multi Snow Country ': [movieHit(2, 'Snow Country', 1957)],
            'movie Snow Country 1957': 500,
          }),
        },
        { query: 'Snow Country 1957' },
      ),
    );
    expect(partial.map((item) => item.externalIds.tmdb)).toEqual([2]);

    const authError = await Effect.runPromise(
      Effect.flip(
        searchTitlesFuzzy(
          {
            token: 'test',
            fetch: endpointFetch({
              'multi Snow Country 1957 ': 401,
              'multi Snow Country ': 401,
              'movie Snow Country 1957': 401,
            }),
          },
          { query: 'Snow Country 1957' },
        ),
      ),
    );
    expect(authError._tag).toBe('ProviderAuthError');

    for (const query of ['1984', '... 1984', `${'x'.repeat(121)} 2020`]) {
      const requests: string[] = [];
      await Effect.runPromise(
        searchTitlesFuzzy({ token: 'test', fetch: endpointFetch({}, requests) }, { query }),
      );
      expect(requests).toEqual([`multi ${query} `]);
    }

    const unseparatedRequests: string[] = [];
    await Effect.runPromise(
      searchTitlesFuzzy(
        { token: 'test', fetch: endpointFetch({}, unseparatedRequests) },
        { query: 'Room 11984' },
      ),
    );
    expect(unseparatedRequests).toEqual(['multi Room 11984 ', 'multi room ', 'multi 11984 ']);
  });

  test('matches translated originals and keeps Unicode code points in single-word prefixes', async () => {
    const requests: string[] = [];
    const results = await Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: searchFetch(
            {
              fabuleux: [
                {
                  id: 1,
                  media_type: 'movie',
                  title: 'Amélie',
                  original_title: 'Le Fabuleux Destin d’Amélie Poulain',
                },
                {
                  id: 2,
                  media_type: 'tv',
                  name: 'The Fabulous Show',
                  original_name: 'Le Fabuleux Spectacle',
                },
              ],
            },
            requests,
          ),
        },
        { query: 'le fabuleux' },
      ),
    );
    expect(results.map((item) => item.id)).toEqual(['tmdb-movie-1', 'tmdb-tv-2']);

    const unicode = await Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: searchFetch(
            {
              'こちら𠮷田': [{ id: 1, media_type: 'movie', title: 'こちら𠮷田' }],
              'こちら𠮷': [{ id: 2, media_type: 'tv', name: 'こちら𠮷田' }],
            },
            requests,
          ),
        },
        { query: 'こちら𠮷田' },
      ),
    );
    expect(unicode.map((item) => item.id)).toEqual(['tmdb-movie-1', 'tmdb-tv-2']);
  });

  test('does not broaden short or oversized queries, and does not fetch empty ones', async () => {
    for (const query of ['it', 'dune', 'x'.repeat(121)]) {
      const requests: string[] = [];
      expect(
        await Effect.runPromise(
          searchTitlesFuzzy(
            {
              token: 'test',
              fetch: searchFetch({}, requests),
            },
            { query },
          ),
        ),
      ).toEqual([]);
      expect(requests).toHaveLength(1);
    }

    const emptyRequests: string[] = [];
    expect(
      await Effect.runPromise(
        searchTitlesFuzzy(
          {
            token: 'test',
            fetch: searchFetch({}, emptyRequests),
          },
          { query: '  ...  ' },
        ),
      ),
    ).toEqual([]);
    expect(emptyRequests).toHaveLength(0);
  });

  test('fallback failures keep direct results, and a primary failure surfaces without fallbacks', async () => {
    const requests: string[] = [];
    const results = await Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: searchFetch(
            {
              interstelar: [{ id: 1, media_type: 'movie', title: 'Interstelar' }],
              interstellar: 500,
              interste: 500,
            },
            requests,
          ),
        },
        { query: 'interstelar' },
      ),
    );
    expect(results.map((item) => item.title)).toEqual(['Interstelar']);
    expect(requests).toHaveLength(3);

    const primaryRequests: string[] = [];
    const error = await Effect.runPromise(
      Effect.flip(
        searchTitlesFuzzy(
          {
            token: 'test',
            fetch: searchFetch({ interstelar: 401 }, primaryRequests),
          },
          { query: 'interstelar' },
        ),
      ),
    );
    expect(error._tag).toBe('ProviderAuthError');
    expect(primaryRequests).toHaveLength(1);
  });

  test('cancellation aborts the supplemental fetch rather than swallowing interruption', async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const controller = new AbortController();
    const pending = Effect.runPromise(
      searchTitlesFuzzy(
        {
          token: 'test',
          fetch: (input, options) => {
            if (new URL(String(input)).searchParams.get('query') === 'matrx') {
              return Promise.resolve(Response.json({ results: [] }));
            }
            return new Promise<Response>((_resolve, reject) => {
              const signal = options?.signal as AbortSignal;
              signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
              started.resolve(signal);
            });
          },
        },
        { query: 'matrx' },
      ),
      { signal: controller.signal },
    );
    const signal = await started.promise;
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(signal.aborted).toBe(true);
  });
});
