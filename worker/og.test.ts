import { expect, test } from 'bun:test';

import { cachedCard, cardMetaTags, parseCardPath, resolveCard, withPageMeta, type CardSource } from './og';

test('reads a card source only from the app routes it knows, with ids it can safely interpolate', () => {
  expect(parseCardPath('/details/tmdb/movie-603')).toEqual({
    kind: 'media',
    provider: 'tmdb',
    id: 'movie-603',
  });
  expect(parseCardPath('/details/anilist/21/manga')).toEqual({
    kind: 'media',
    provider: 'anilist',
    id: '21',
  });
  expect(parseCardPath('/episode/tmdb/tv-1396/1/3')).toEqual({
    kind: 'media',
    provider: 'tmdb',
    id: 'tv-1396',
    episode: 'Season 1 · Episode 3',
  });
  expect(parseCardPath('/episode/anilist/21/1000')).toEqual({
    kind: 'media',
    provider: 'anilist',
    id: '21',
    episode: 'Episode 1000',
  });
  expect(parseCardPath('/person/anilist/95185')).toEqual({
    kind: 'person',
    provider: 'anilist',
    id: '95185',
  });
  expect(parseCardPath('/person/lookup/Hayao%20Miyazaki')).toEqual({
    kind: 'name',
    eyebrow: 'Person',
    name: 'Hayao Miyazaki',
  });
  expect(parseCardPath('/details/hardcover/books-dune')).toEqual({
    kind: 'media',
    provider: 'hardcover',
    id: 'books-dune',
  });
  expect(parseCardPath('/person/imdb/nm0000093')).toEqual({
    kind: 'person',
    provider: 'imdb',
    id: 'nm0000093',
  });
  expect(parseCardPath('/person/hardcover/authors-frank-herbert')).toEqual({
    kind: 'person',
    provider: 'hardcover',
    id: 'authors-frank-herbert',
  });
  expect(parseCardPath('/lists/hardcover/12')).toEqual({ kind: 'hardcoverList', id: '12' });
  expect(parseCardPath('/studio/tmdb/3')).toEqual({ kind: 'studio', id: '3' });
  expect(parseCardPath('/lists/serializd/100')).toEqual({ kind: 'serializdList', id: '100' });
  expect(parseCardPath('/lists/letterboxd/official/letterboxds-top-500-films')).toEqual({
    kind: 'letterboxdList',
    owner: 'official',
    slug: 'letterboxds-top-500-films',
  });

  for (const path of [
    '/details/tmdb/person-1',
    '/details/tmdb/movie-1%2F..%2Fconfiguration',
    '/details/bogus/1',
    '/details/simkl/1/x/y',
    '/episode/tmdb/tv-1',
    '/person/tmdb/abc',
    '/person/imdb/tt0137523',
    '/person/hardcover/frank-herbert',
    '/studio/lookup/%E0%A4%A',
    '/lists/letterboxd/a/../b',
    '/search',
  ]) {
    expect(parseCardPath(path)).toBeNull();
  }
});

test('escapes upstream text in the injected tags', () => {
  const tags = cardMetaTags(
    { title: 'A "B" <script>', description: 'x & y', posters: [] },
    new URL('https://shinobu.glpecile.xyz/details/simkl/1'),
  );
  expect(tags).toContain('<title>A &quot;B&quot; &lt;script&gt; — Shinobu</title>');
  expect(tags).toContain('<meta property="og:description" content="x &amp; y" />');
  expect(tags).toContain(
    '<meta property="og:image" content="https://shinobu.glpecile.xyz/og/details/simkl/1.png" />',
  );
});

test('Simkl previews use typed details for their overview and English anime title', async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [type, path] of [
      ['movie', 'movies'],
      ['tv', 'tv'],
      ['anime', 'anime'],
    ]) {
      globalThis.fetch = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        if (url.pathname === '/search/id') return Response.json([{ type, title: 'Search title' }]);
        if (url.pathname === `/${path}/1` && url.searchParams.get('extended') === 'full') {
          return Response.json({
            title: 'Original title',
            ...(type === 'anime' ? { en_title: 'English title' } : {}),
            overview: 'Full overview',
          });
        }
        return new Response(null, { status: 404 });
      }) as typeof fetch;
      const card = await resolveCard(
        { kind: 'media', provider: 'simkl', id: '1' },
        { EXPO_PUBLIC_SIMKL_CLIENT_ID: 'test' },
      );
      expect(card?.title).toBe(type === 'anime' ? 'English title' : 'Original title');
      expect(card?.description).toBe('Full overview');
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('unresolved pages get a title while preserving the site preview image', async () => {
  const cacheDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: { match: async () => undefined } },
  });
  try {
    const response = await withPageMeta(
      new Request('https://example.test/details/trakt/1'),
      new Response(
        '<html><head><meta property="og:image" content="/og/site.png"><meta name="description" content="Site description"></head><body>App</body></html>',
        { status: 404 },
      ),
      {},
      { waitUntil() {} },
    );
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<title>Shinobu</title>');
    expect(html).toContain('<meta property="og:title" content="Shinobu" />');
    expect(html).toContain('<meta property="og:image" content="/og/site.png">');
    expect(html).toContain('<meta name="description" content="Site description">');
  } finally {
    if (cacheDescriptor) Object.defineProperty(globalThis, 'caches', cacheDescriptor);
    else Reflect.deleteProperty(globalThis, 'caches');
  }
});

const TMDB_IMAGE = 'https://image.tmdb.org/t/p/w342';

type Route = (url: URL, init: RequestInit | undefined) => Response | Promise<Response>;

async function withFetch<T>(route: Route, run: (calls: Array<[URL, RequestInit | undefined]>) => Promise<T>) {
  const originalFetch = globalThis.fetch;
  const calls: Array<[URL, RequestInit | undefined]> = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push([url, init]);
    return route(url, init);
  }) as typeof fetch;
  try {
    return await run(calls);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const notFound = () => new Response(null, { status: 404 });
const tmdbEnv = { EXPO_PUBLIC_TMDB_TOKEN: 'tok' };

const media = (provider: string, id: string) => ({ kind: 'media', provider, id }) as CardSource;
const resolveMedia = (provider: 'imdb' | 'anilist' | 'letterboxd', id: string) =>
  resolveCard({ kind: 'media', provider, id }, tmdbEnv);
const resolveLetterboxdList = (slug: string) =>
  resolveCard({ kind: 'letterboxdList', owner: 'official', slug }, {});

test('accepts every media provider id shape and the route lengths the app links to', () => {
  expect(parseCardPath('/details/tmdb/tv-1')).toEqual(media('tmdb', 'tv-1'));
  expect(parseCardPath('/details/serializd/5')).toEqual(media('serializd', '5'));
  expect(parseCardPath('/details/imdb/tt0137523')).toEqual(media('imdb', 'tt0137523'));
  expect(parseCardPath('/details/simkl/1')).toEqual(media('simkl', '1'));
  expect(parseCardPath('/details/trakt/999999999999999')).toEqual(media('trakt', '999999999999999'));
  expect(parseCardPath('/details/letterboxd/the-matrix')).toEqual(media('letterboxd', 'the-matrix'));
  expect(parseCardPath(`/details/letterboxd/${'a'.repeat(200)}`)).toEqual(
    media('letterboxd', 'a'.repeat(200)),
  );
  expect(parseCardPath('/details/hardcover/1')).toEqual(media('hardcover', '1'));
  expect(parseCardPath('/details/hardcover/123')).toEqual(media('hardcover', '123'));
  expect(parseCardPath('/details/hardcover/books-dune-messiah')).toEqual(
    media('hardcover', 'books-dune-messiah'),
  );
  expect(parseCardPath('/episode/tmdb/tv-1/1234')).toEqual({
    kind: 'media', provider: 'tmdb', id: 'tv-1',
    episode: 'Episode 1234',
  });
  expect(parseCardPath('/episode/tmdb/tv-1/0/0')).toEqual({
    kind: 'media', provider: 'tmdb', id: 'tv-1',
    episode: 'Season 0 · Episode 0',
  });
  expect(parseCardPath('/person/tmdb/1')).toEqual({ kind: 'person', provider: 'tmdb', id: '1' });
  expect(parseCardPath('/person/hardcover/12')).toEqual({
    kind: 'person',
    provider: 'hardcover',
    id: '12',
  });
  expect(parseCardPath('/person/lookup/%20%20Ann%20')).toEqual({
    kind: 'name',
    eyebrow: 'Person',
    name: 'Ann',
  });
  expect(parseCardPath(`/person/lookup/${'n'.repeat(200)}`)).toEqual({
    kind: 'name',
    eyebrow: 'Person',
    name: 'n'.repeat(200),
  });
  expect(parseCardPath('/studio/lookup/Ghibli')).toEqual({
    kind: 'name',
    eyebrow: 'Studio',
    name: 'Ghibli',
  });
  expect(parseCardPath(`/lists/letterboxd/${'O_-9'.repeat(9)}abc/a-1`)).toEqual({
    kind: 'letterboxdList',
    owner: `${'O_-9'.repeat(9)}abc`,
    slug: 'a-1',
  });
});

test('rejects malformed ids, extra or missing segments, and unknown providers', () => {
  for (const path of [
    '/',
    '/details',
    '/details/tmdb',
    '/details/letterboxd',
    '/details/toString/1',
    '/details/a/b/c/d',
    '/details/tmdb/movie-0',
    '/details/tmdb/xmovie-1',
    '/details/tmdb/movie-1x',
    '/details/tmdb/movie-1234567890123456',
    '/details/serializd/0',
    '/details/serializd/01',
    '/details/serializd/1a',
    '/details/serializd/a1',
    '/details/serializd/1234567890123456',
    '/details/imdb/tt',
    '/details/imdb/xtt1',
    '/details/imdb/tt1x',
    '/details/imdb/tt1234567890123',
    '/details/letterboxd/The-Matrix',
    '/details/letterboxd/a--b',
    '/details/letterboxd/-a',
    '/details/letterboxd/a-',
    '/details/letterboxd/a_b',
    `/details/letterboxd/${'a'.repeat(201)}`,
    '/details/hardcover/books-',
    '/details/hardcover/0',
    '/details/hardcover/xbooks-a',
    '/details/hardcover/books-a!',
    `/details/hardcover/books-${'a'.repeat(195)}`,
    '/episode/tmdb/tv-1/1/2/3',
    '/episode/tmdb/tv-1/a',
    '/episode/tmdb/tv-1/1a',
    '/episode/tmdb/tv-1/a1',
    '/episode/tmdb/tv-1/12345',
    '/episode/tmdb/tv-1/1/12345',
    '/episode/tmdb/tv-1/',
    '/person/tmdb/1/x',
    '/person/tmdb',
    '/person/tmdb/0',
    '/person/anilist/1a',
    '/person/lookup/',
    '/person/lookup/%20%20',
    `/person/lookup/${'n'.repeat(201)}`,
    '/person/imdb/nm',
    '/person/imdb/xnm1',
    '/person/imdb/nm1x',
    '/person/imdb/nm1234567890123',
    '/person/hardcover/authors-',
    '/person/hardcover/xauthors-a',
    '/person/hardcover/authors-A',
    '/person/simkl/1',
    '/studio/tmdb/3/x',
    '/studio/tmdb',
    '/studio/tmdb/abc',
    '/studio/other/3',
    '/studio/lookup/',
    '/lists/serializd/100/x',
    '/lists/serializd/abc',
    '/lists/hardcover/12/x',
    '/lists/hardcover/abc',
    '/lists/letterboxd/a',
    '/lists/letterboxd/a/b/c',
    `/lists/letterboxd/${'a'.repeat(40)}/b`,
    '/lists/letterboxd/a.b/c',
    '/lists/letterboxd/a/B',
    '/lists/letterboxd/a/b_c',
    `/lists/letterboxd/a/${'b'.repeat(201)}`,
    '/lists/other/1',
  ]) {
    expect([path, parseCardPath(path)]).toEqual([path, null]);
  }
});

test('TMDB media cards read the typed detail with the bundled token, and need one', async () => {
  await withFetch(
    (url) => {
      if (url.pathname === '/3/movie/603')
        return Response.json({
          title: 'The Matrix',
          overview: 'A hacker learns.',
          poster_path: '/m.jpg',
          release_date: '1999-03-31',
        });
      if (url.pathname === '/3/tv/1396')
        return Response.json({ name: 'Breaking Bad', first_air_date: '2008-01-20', overview: '' });
      if (url.pathname === '/3/tv/7') return Response.json({});
      if (url.pathname === '/3/tv/8')
        return Response.json({ status_message: 'not found', name: 'Error' }, { status: 404 });
      return notFound();
    },
    async (calls) => {
      expect(
        await resolveCard({ kind: 'media', provider: 'tmdb', id: 'movie-603' }, tmdbEnv),
      ).toEqual({
        title: 'The Matrix',
        eyebrow: 'Movie · 1999',
        description: 'A hacker learns.',
        posters: [`${TMDB_IMAGE}/m.jpg`],
      });
      expect(String(calls[0][0])).toBe('https://api.themoviedb.org/3/movie/603');
      expect(new Headers(calls[0][1]?.headers).get('Authorization')).toBe('Bearer tok');
      expect(calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
      expect(
        await resolveCard({ kind: 'media', provider: 'serializd', id: '1396' }, tmdbEnv),
      ).toEqual({
        title: 'Breaking Bad',
        eyebrow: 'TV · 2008',
        description: undefined,
        posters: [],
      });
      expect(await resolveCard({ kind: 'media', provider: 'tmdb', id: 'tv-7' }, tmdbEnv)).toEqual(
        { title: '', eyebrow: 'TV', description: undefined, posters: [] },
      );
      expect(
        await resolveCard({ kind: 'media', provider: 'tmdb', id: 'movie-1' }, tmdbEnv),
      ).toBeNull();
      expect(await resolveCard({ kind: 'media', provider: 'tmdb', id: 'tv-8' }, tmdbEnv)).toBeNull();
      const before = calls.length;
      expect(await resolveCard({ kind: 'media', provider: 'tmdb', id: 'movie-603' }, {})).toBeNull();
      expect(calls.length).toBe(before);
    },
  );
});

test('a failed or slow upstream read resolves no card instead of throwing', async () => {
  await withFetch(
    () => {
      throw new Error('offline');
    },
    async () => {
      expect(
        await resolveCard({ kind: 'media', provider: 'tmdb', id: 'movie-603' }, tmdbEnv),
      ).toBeNull();
    },
  );
});

test('IMDb ids resolve through TMDB find, preferring a movie over a show', async () => {
  const results: Record<string, unknown> = {
    tt1: { movie_results: [{ title: 'Film', release_date: '2001-01-01' }], tv_results: [{ name: 'Show' }] },
    tt2: { movie_results: [], tv_results: [{ name: 'Show', first_air_date: '2002-01-01' }] },
    tt3: { movie_results: [], tv_results: [] },
  };
  await withFetch(
    (url) => {
      const id = url.pathname.replace('/3/find/', '');
      return url.searchParams.get('external_source') === 'imdb_id' && results[id]
        ? Response.json(results[id])
        : notFound();
    },
    async () => {
      expect(await resolveMedia('imdb', 'tt1')).toMatchObject({ title: 'Film', eyebrow: 'Movie · 2001' });
      expect(await resolveMedia('imdb', 'tt2')).toMatchObject({ title: 'Show', eyebrow: 'TV · 2002' });
      expect(await resolveMedia('imdb', 'tt3')).toBeNull();
      expect(await resolveMedia('imdb', 'tt4')).toBeNull();
    },
  );
});

test('AniList media cards post the GraphQL id and strip markup and spoilers from the description', async () => {
  const bodies: unknown[] = [];
  await withFetch(
    async (url, init) => {
      expect(String(url)).toBe('https://graphql.anilist.co/');
      expect(init?.method).toBe('POST');
      expect(new Headers(init?.headers).get('Content-Type')).toBe('application/json');
      expect(new Headers(init?.headers).get('Accept')).toBe('application/json');
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      if (body.variables.id === 2) return Response.json({ data: { Media: null } });
      if (body.variables.id === 3) return Response.json({});
      if (body.variables.id === 5) return notFound();
      if (body.variables.id === 6)
        return Response.json({
          data: {
            Media: {
              title: { english: 'English', romaji: 'Romaji' },
              format: 'MOVIE',
              startDate: { year: null },
              description: 'one\ntwo<br>three\n  __Born:__ 1941\nfoo__bar__ baz',
              coverImage: { extraLarge: null },
            },
          },
        });
      if (body.variables.id === 4)
        return Response.json({
          data: {
            Media: {
              title: { english: null, romaji: null },
              format: null,
              startDate: { year: null },
              description: '<br>',
              coverImage: { extraLarge: null },
            },
          },
        });
      return Response.json({
        data: {
          Media: {
            title: { english: null, romaji: 'Romaji' },
            format: 'TV_SHORT',
            startDate: { year: 2020 },
            description:
              'Line <i>one</i>~!secret\nspoiler!~ and [a link](https://x.test).<br>\n__Height:__ 170cm\n**Bold** heading\n# Title\n[Site](https://a) | [B](https://b)\nThen __kept__ **text** ~~gone~~   end',
            coverImage: { extraLarge: 'https://img.test/c.jpg' },
          },
        },
      });
    },
    async () => {
      expect(await resolveMedia('anilist', '21')).toEqual({
        title: 'Romaji',
        eyebrow: 'TV SHORT · 2020',
        description: 'Line one and a link. Then kept text gone end',
        posters: ['https://img.test/c.jpg'],
      });
      expect(bodies[0]).toMatchObject({ variables: { id: 21 } });
      expect((bodies[0] as { query: string }).query).toContain('Media(id:$id)');
      expect(await resolveMedia('anilist', '2')).toBeNull();
      expect(await resolveMedia('anilist', '3')).toBeNull();
      expect(await resolveMedia('anilist', '5')).toBeNull();
      expect(await resolveMedia('anilist', '6')).toEqual({
        title: 'English',
        eyebrow: 'MOVIE',
        description: 'one two three foobar baz',
        posters: [],
      });
      expect(await resolveMedia('anilist', '4')).toEqual({
        title: '',
        eyebrow: undefined,
        description: undefined,
        posters: [],
      });
    },
  );
});

test('Simkl previews need the client id, a known type, and the typed detail read', async () => {
  const searches: Record<string, unknown> = {
    '1': [{ type: 'movie' }],
    '2': [{ type: 'anime' }],
    '3': [{ type: 'tv' }],
    '4': [{ type: 'person' }],
    '5': [],
    '6': [{ type: 'movie' }],
  };
  await withFetch(
    (url) => {
      expect(url.searchParams.get('client_id')).toBe('a b');
      if (url.pathname === '/search/id') {
        const hit = searches[url.searchParams.get('simkl') ?? ''];
        return hit ? Response.json(hit) : notFound();
      }
      if (url.pathname === '/movies/6') return notFound();
      return Response.json({ title: 'T', en_title: '', year: 2000, poster: 'ab/cd', overview: '' });
    },
    async (calls) => {
      const env = { EXPO_PUBLIC_SIMKL_CLIENT_ID: 'a b' };
      const resolve = (id: string) => resolveCard({ kind: 'media', provider: 'simkl', id }, env);
      expect(await resolve('1')).toEqual({
        title: 'T',
        eyebrow: 'Movie · 2000',
        description: undefined,
        posters: ['https://simkl.in/posters/ab/cd_m.jpg'],
      });
      expect(String(calls[0][0])).toBe('https://api.simkl.com/search/id?simkl=1&client_id=a%20b');
      expect(String(calls[1][0])).toBe(
        'https://api.simkl.com/movies/1?extended=full&client_id=a%20b',
      );
      expect((await resolve('2'))?.eyebrow).toBe('Anime · 2000');
      expect((await resolve('3'))?.eyebrow).toBe('TV · 2000');
      expect(await resolve('4')).toBeNull();
      expect(await resolve('5')).toBeNull();
      expect(await resolve('6')).toBeNull();
      expect(await resolve('7')).toBeNull();
      const before = calls.length;
      expect(await resolveCard({ kind: 'media', provider: 'simkl', id: '1' }, {})).toBeNull();
      expect(calls.length).toBe(before);
    },
  );
  await withFetch(
    (url) =>
      url.pathname === '/search/id'
        ? Response.json([{ type: 'tv' }])
        : Response.json({ title: 'T' }),
    async () => {
      expect(
        await resolveCard(
          { kind: 'media', provider: 'simkl', id: '1' },
          { EXPO_PUBLIC_SIMKL_CLIENT_ID: 'id' },
        ),
      ).toEqual({ title: 'T', eyebrow: 'TV', description: undefined, posters: [] });
    },
  );
});

test('Letterboxd film and list cards read the page OG tags, decoding entities', async () => {
  const film = `<meta property="og:title" content="Amélie &amp; &#39;Co&#x27; &QUOT;x&quot; &lt;y&gt; &apos;z&apos; &bogus; (2001)" />
<meta property="og:description" content="  A‎   whimsical
 tale.  " />
<script>{"image":"https://a.ltrbxd.com/resized/film-poster/1/a.jpg"}</script>`;
  await withFetch(
    (url, init) => {
      expect(new Headers(init?.headers).get('User-Agent')).toBe('Mozilla/5.0');
      switch (url.pathname) {
        case '/film/amelie/':
          return new Response(film);
        case '/film/untitled/':
          return new Response('<meta property="og:title" content="No Year 99" />');
        case '/film/suffixed/':
          return new Response('<meta property="og:title" content="Title (2001) Cut" />');
        case '/film/blank/':
          return new Response('<html></html>');
        case '/official/list/top/':
          return new Response(
            '<meta property="og:title" content="Top 500" /><meta property="og:description" content="Best" /><meta property="og:image" content="https://a.ltrbxd.com/b.jpg" />',
          );
        case '/official/list/empty/':
          return new Response('<meta property="og:title" content="" />');
        default:
          return notFound();
      }
    },
    async (calls) => {
      expect(await resolveMedia('letterboxd', 'amelie')).toEqual({
        title: `Amélie & 'Co' "x" <y> 'z' &bogus;`,
        eyebrow: 'Movie · 2001',
        description: 'A whimsical tale.',
        posters: ['https://a.ltrbxd.com/resized/film-poster/1/a.jpg'],
      });
      expect(String(calls[0][0])).toBe('https://letterboxd.com/film/amelie/');
      expect(await resolveMedia('letterboxd', 'untitled')).toEqual({
        title: 'No Year 99',
        eyebrow: 'Movie',
        description: undefined,
        posters: [],
      });
      expect(await resolveMedia('letterboxd', 'suffixed')).toMatchObject({ title: 'Title (2001) Cut', eyebrow: 'Movie' });
      expect(await resolveMedia('letterboxd', 'blank')).toBeNull();
      expect(await resolveMedia('letterboxd', 'missing')).toBeNull();
      expect(await resolveLetterboxdList('top')).toEqual({
        title: 'Top 500',
        eyebrow: 'Letterboxd list',
        description: 'Best',
        posters: [],
        backdrop: 'https://a.ltrbxd.com/b.jpg',
      });
      expect(await resolveLetterboxdList('empty')).toBeNull();
      expect(await resolveLetterboxdList('missing')).toBeNull();
    },
  );
});

test('Trakt, Hardcover and their lists have no preview source', async () => {
  await withFetch(
    () => {
      throw new Error('no fetch expected');
    },
    async (calls) => {
      expect(await resolveCard({ kind: 'media', provider: 'trakt', id: '1' }, tmdbEnv)).toBeNull();
      expect(
        await resolveCard({ kind: 'media', provider: 'hardcover', id: '1' }, tmdbEnv),
      ).toBeNull();
      expect(
        await resolveCard({ kind: 'person', provider: 'hardcover', id: '1' }, tmdbEnv),
      ).toBeNull();
      expect(await resolveCard({ kind: 'hardcoverList', id: '1' }, tmdbEnv)).toBeNull();
      expect(calls).toEqual([]);
    },
  );
});

test('an episode card keeps the show and replaces its eyebrow', async () => {
  await withFetch(
    () => Response.json({ name: 'Show', first_air_date: '2008-01-01' }),
    async () => {
      expect(
        await resolveCard(
          { kind: 'media', provider: 'tmdb', id: 'tv-1', episode: 'Episode 3' },
          tmdbEnv,
        ),
      ).toMatchObject({ title: 'Show', eyebrow: 'Episode 3' });
    },
  );
  await withFetch(notFound, async () => {
    expect(
      await resolveCard(
        { kind: 'media', provider: 'tmdb', id: 'tv-1', episode: 'Episode 3' },
        tmdbEnv,
      ),
    ).toBeNull();
  });
});

test('person and studio cards come from TMDB, IMDb find, AniList staff, or the looked-up name', async () => {
  await withFetch(
    (url, init) => {
      if (url.hostname === 'graphql.anilist.co') {
        const { query, variables } = JSON.parse(String(init?.body));
        expect(query).toContain('Staff(id:$id)');
        if (variables.id === 2) return Response.json({ data: { Staff: null } });
        if (variables.id === 4) return notFound();
        return Response.json({
          data: {
            Staff: {
              name: { full: variables.id === 1 ? 'Staff' : 'Nobody' },
              description: variables.id === 1 ? '__Born:__ 1941\nAnimator.' : null,
              image: { large: variables.id === 1 ? 'https://img.test/s.jpg' : null },
              primaryOccupations: variables.id === 1 ? ['Director', 'Writer', 'Producer'] : [],
            },
          },
        });
      }
      switch (url.pathname) {
        case '/3/person/1':
          return Response.json({
            name: 'Hayao',
            biography: 'Bio',
            profile_path: '/h.jpg',
            known_for_department: 'Directing',
          });
        case '/3/person/2':
          return Response.json({ name: 'Plain', biography: '', known_for_department: '' });
        case '/3/find/nm1':
          return url.searchParams.get('external_source') === 'imdb_id'
            ? Response.json({ person_results: [{ id: 1 }] })
            : notFound();
        case '/3/find/nm2':
          return Response.json({ person_results: [] });
        case '/3/find/nm3':
          return Response.json({});
        case '/3/company/3':
          return Response.json({ name: 'Ghibli', description: 'Studio Ghibli' });
        case '/3/company/4':
          return Response.json({ name: 'Bare', description: '' });
        default:
          return notFound();
      }
    },
    async (calls) => {
      const person = (provider: 'tmdb' | 'imdb' | 'anilist', id: string) =>
        resolveCard({ kind: 'person', provider, id }, tmdbEnv);
      const hayao = {
        title: 'Hayao',
        eyebrow: 'Directing',
        description: 'Bio',
        posters: [`${TMDB_IMAGE}/h.jpg`],
      };
      expect(await person('tmdb', '1')).toEqual(hayao);
      expect(await person('tmdb', '2')).toEqual({
        title: 'Plain',
        eyebrow: 'Person',
        description: undefined,
        posters: [],
      });
      expect(await person('tmdb', '9')).toBeNull();
      expect(await person('imdb', 'nm1')).toEqual(hayao);
      expect(await person('imdb', 'nm2')).toBeNull();
      expect(await person('imdb', 'nm3')).toBeNull();
      expect(await person('imdb', 'nm4')).toBeNull();
      expect(calls.filter(([url]) => url.pathname.startsWith('/3/person/'))).toHaveLength(4);
      expect(await person('anilist', '4')).toBeNull();
      expect(await person('anilist', '1')).toEqual({
        title: 'Staff',
        eyebrow: 'Director · Writer',
        description: 'Animator.',
        posters: ['https://img.test/s.jpg'],
      });
      expect(await person('anilist', '2')).toBeNull();
      expect(await person('anilist', '3')).toEqual({
        title: 'Nobody',
        eyebrow: 'Person',
        description: undefined,
        posters: [],
      });
      expect(await resolveCard({ kind: 'studio', id: '3' }, tmdbEnv)).toEqual({
        title: 'Ghibli',
        eyebrow: 'Studio',
        description: 'Studio Ghibli',
        posters: [],
      });
      expect(await resolveCard({ kind: 'studio', id: '4' }, tmdbEnv)).toEqual({
        title: 'Bare',
        eyebrow: 'Studio',
        description: undefined,
        posters: [],
      });
      expect(await resolveCard({ kind: 'studio', id: '5' }, tmdbEnv)).toBeNull();
      expect(
        await resolveCard({ kind: 'name', eyebrow: 'Studio', name: 'Ghibli' }, tmdbEnv),
      ).toEqual({ title: 'Ghibli', eyebrow: 'Studio', posters: [] });
    },
  );
});

test('Serializd list cards count shows and take up to four season or banner posters', async () => {
  const items = [
    { season: { posterPath: '/s1.jpg' }, bannerImage: '/b1.jpg' },
    { season: null, bannerImage: '/b2.jpg' },
    { season: { posterPath: '' }, bannerImage: null },
    {},
    { bannerImage: '/b5.jpg' },
    { bannerImage: '/b6.jpg' },
    { bannerImage: '/b7.jpg' },
  ];
  await withFetch(
    (url, init) => {
      expect(new Headers(init?.headers).get('X-Requested-With')).toBe('serializd_vercel');
      expect(new Headers(init?.headers).get('Origin')).toBe('https://www.serializd.com');
      if (url.pathname === '/api/list/1')
        return Response.json({
          listName: 'Faves',
          listDescription: 'Mine',
          owner: { username: 'gian' },
          numberOfItems: 6,
          listItems: items,
        });
      if (url.pathname === '/api/list/2')
        return Response.json({
          listName: 'One',
          listDescription: null,
          owner: { username: 'gian' },
          numberOfItems: 1,
          listItems: [],
        });
      return notFound();
    },
    async (calls) => {
      expect(await resolveCard({ kind: 'serializdList', id: '1' }, {})).toEqual({
        title: 'Faves',
        eyebrow: 'Serializd list · 6 shows · by gian',
        description: 'Mine',
        posters: [`${TMDB_IMAGE}/s1.jpg`, `${TMDB_IMAGE}/b2.jpg`, `${TMDB_IMAGE}/b5.jpg`, `${TMDB_IMAGE}/b6.jpg`],
      });
      expect(String(calls[0][0])).toBe('https://serializd.onrender.com/api/list/1');
      expect(await resolveCard({ kind: 'serializdList', id: '2' }, {})).toEqual({
        title: 'One',
        eyebrow: 'Serializd list · 1 show · by gian',
        description: undefined,
        posters: [],
      });
      expect(await resolveCard({ kind: 'serializdList', id: '3' }, {})).toBeNull();
    },
  );
});

test('the page tags carry every OG and Twitter field, and clip long descriptions', () => {
  const url = new URL('https://shinobu.glpecile.xyz/details/simkl/1?ref=x#top');
  expect(cardMetaTags({ title: 'T', eyebrow: 'Movie', posters: [] }, url)).toBe(
    [
      '<title>T — Shinobu</title>',
      '<meta property="og:site_name" content="Shinobu" />',
      '<meta property="og:type" content="website" />',
      '<meta property="og:url" content="https://shinobu.glpecile.xyz/details/simkl/1" />',
      '<meta property="og:title" content="T" />',
      '<meta property="og:description" content="Movie" />',
      '<meta name="description" content="Movie" />',
      '<meta property="og:image" content="https://shinobu.glpecile.xyz/og/details/simkl/1.png" />',
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
      '<meta name="twitter:card" content="summary_large_image" />',
    ].join(''),
  );
  expect(cardMetaTags({ title: 'T', posters: [] }, url)).toContain(
    '<meta name="description" content="" />',
  );
  const exact = 'x'.repeat(300);
  expect(cardMetaTags({ title: 'T', description: exact, posters: [] }, url)).toContain(
    `content="${exact}"`,
  );
  const long = `${'y'.repeat(296)}  ${'z'.repeat(10)}`;
  expect(cardMetaTags({ title: 'T', description: long, posters: [] }, url)).toContain(
    `<meta name="description" content="${'y'.repeat(296)}…" />`,
  );
});

function withCaches<T>(store: Map<string, Response>, run: () => Promise<T>) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: {
      default: {
        match: async (request: Request) => store.get(request.url)?.clone(),
        put: async (request: Request, response: Response) => {
          store.set(request.url, response);
        },
      },
    },
  });
  return run().finally(() => {
    if (descriptor) Object.defineProperty(globalThis, 'caches', descriptor);
    else Reflect.deleteProperty(globalThis, 'caches');
  });
}

test('caches a resolved card for a day and serves the cached copy without an upstream read', async () => {
  const store = new Map<string, Response>();
  const pending: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pending.push(p) };
  const url = new URL('https://example.test/studio/tmdb/3');
  await withCaches(store, () =>
    withFetch(
      (u) => (u.pathname === '/3/company/3' ? Response.json({ name: 'Ghibli' }) : notFound()),
      async (calls) => {
        const card = await cachedCard({ kind: 'studio', id: '3' }, url, tmdbEnv, ctx);
        expect(card).toMatchObject({ title: 'Ghibli' });
        await Promise.all(pending);
        const stored = store.get('https://example.test/og-card/studio/tmdb/3');
        expect(stored?.headers.get('Cache-Control')).toBe('public, max-age=86400');
        expect(await cachedCard({ kind: 'studio', id: '3' }, url, tmdbEnv, ctx)).toEqual(card);
        expect(calls.length).toBe(1);
        expect(
          await cachedCard(
            { kind: 'studio', id: '4' },
            new URL('https://example.test/studio/tmdb/4'),
            tmdbEnv,
            ctx,
          ),
        ).toBeNull();
        expect(pending.length).toBe(1);
      },
    ),
  );
});

const shell = () =>
  new Response(
    '<html><head><title>Old</title><meta property="og:image" content="/og/site.png"><meta name="twitter:card" content="summary"><meta name="description" content="Site"><meta name="viewport" content="width=device-width"></head><body>App</body></html>',
    { status: 404, headers: { 'Content-Type': 'text/html' } },
  );

test('a recognized 404 shell is served with the card tags in place of the site defaults', async () => {
  const ctx = { waitUntil() {} };
  await withCaches(new Map(), async () => {
    const response = await withPageMeta(
      new Request('https://example.test/person/lookup/Ann', { method: 'HEAD' }),
      shell(),
      {},
      ctx,
    );
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('text/html');
    expect(html).not.toContain('Old');
    expect(html).not.toContain('/og/site.png');
    expect(html).not.toContain('summary"');
    expect(html).not.toContain('content="Site"');
    expect(html).toContain('<meta name="viewport" content="width=device-width">');
    expect(html).toContain(
      `${cardMetaTags({ title: 'Ann', eyebrow: 'Person', posters: [] }, new URL('https://example.test/person/lookup/Ann'))}</head>`,
    );
    for (const [request, page] of [
      [new Request('https://example.test/person/lookup/Ann', { method: 'POST' }), shell()],
      [new Request('https://example.test/search'), shell()],
      [new Request('https://example.test/person/lookup/Ann'), new Response('ok', { status: 200 })],
    ] as const) {
      expect(await withPageMeta(request, page, {}, ctx)).toBe(page);
    }
  });
});
