import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { ProviderDecodeError } from '@/lib/providers/errors';
import type { AniListDeps } from './deps';
import {
  getAniListStaff,
  getCurrentAnime,
  getCurrentManga,
  getEntryState,
  getListActivity,
  getSeasonalAnime,
  getSeriesNeighbours,
  getViewer,
  MEDIA_FIELDS,
  searchAniListStaff,
  searchAniListStudio,
  searchAnimeFilms,
  searchMedia,
  searchReadingWorks,
} from './reads';

interface SentRequest {
  query: string;
  variables: Record<string, unknown>;
  authorization: string | null;
}

function stub(data: unknown) {
  const requests: SentRequest[] = [];
  const deps: AniListDeps = {
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body));
      const headers = new Headers(init?.headers);
      requests.push({ ...body, authorization: headers.get('Authorization') });
      return Response.json({ data });
    },
    tokens: {
      get: () => ({ accessToken: 'tok' }),
      set: () => {},
      clear: () => {},
    },
  };
  return { deps, requests };
}

const media = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'ANIME',
  title: { english: `Title ${id}` },
  ...extra,
});

describe('getViewer', () => {
  test('returns the signed-in account', async () => {
    const viewer = { id: 7, name: 'gian', avatar: { medium: 'a.png' } };
    const { deps, requests } = stub({ Viewer: viewer });

    expect(await Effect.runPromise(getViewer(deps))).toEqual(viewer);
    expect(requests[0]?.query).toContain('Viewer { id name avatar { medium } }');
    expect(requests[0]?.authorization).toBe('Bearer tok');
  });
});

describe('current lists', () => {
  const entry = (id: number, updatedAt: number, status: string) => ({
    id: id * 10,
    status,
    progress: 2,
    updatedAt,
    media: media(id),
  });

  test('read each media once, newest first, keeping the statuses each list tracks', async () => {
    const anime = stub({
      MediaListCollection: {
        lists: [
          null,
          { entries: null },
          {
            entries: [null, entry(1, 100, 'CURRENT'), entry(2, 200, 'PLANNING')],
          },
          { entries: [entry(1, 300, 'PLANNING')] },
        ],
      },
    });
    const animeRows = await Effect.runPromise(getCurrentAnime(anime.deps, { viewerId: 7 }));
    expect(animeRows.map((row) => [row.item.id, row.status, row.entryId])).toEqual([
      ['anilist-2', 'PLANNING', 20],
      ['anilist-1', 'CURRENT', 10],
    ]);
    expect(anime.requests[0]?.variables).toEqual({ userId: 7 });
    expect(anime.requests[0]?.query).toContain(
      'MediaListCollection(userId: $userId, type: ANIME, status_in: [CURRENT, PLANNING])',
    );
    expect(anime.requests[0]?.query).toContain('title { english romaji native }');
    expect(MEDIA_FIELDS).toContain('description(asHtml: false)');
    expect(anime.requests[0]?.query).toContain('nextAiringEpisode { episode airingAt }');

    expect(
      await Effect.runPromise(
        getCurrentAnime(stub({ MediaListCollection: null }).deps, {
          viewerId: 7,
        }),
      ),
    ).toEqual([]);

    const manga = stub({
      MediaListCollection: {
        lists: [
          {
            entries: [
              {
                id: 1,
                status: 'REPEATING',
                updatedAt: 100,
                media: media(1, { type: 'MANGA' }),
              },
              {
                id: 2,
                status: 'CURRENT',
                updatedAt: 300,
                media: media(2, { type: 'MANGA' }),
              },
              {
                id: 3,
                status: 'PLANNING',
                updatedAt: 200,
                media: media(3, { type: 'MANGA' }),
              },
            ],
          },
        ],
      },
    });
    const mangaRows = await Effect.runPromise(getCurrentManga(manga.deps, { viewerId: 7 }));
    expect(mangaRows.map((row) => [row.item.id, row.status])).toEqual([
      ['anilist-2', 'CURRENT'],
      ['anilist-3', 'PLANNING'],
      ['anilist-1', 'REPEATING'],
    ]);
    expect(manga.requests[0]?.variables).toEqual({ userId: 7 });
    expect(manga.requests[0]?.query).toContain(
      'MediaListCollection(userId: $userId, type: MANGA, status_in: [CURRENT, REPEATING, PLANNING])',
    );
  });
});

describe('getListActivity', () => {
  test('pages watch activity, narrows to one media, and reads to the oldest activity', async () => {
    const empty = stub({ Page: null });
    expect(await Effect.runPromise(getListActivity(empty.deps, { viewerId: 1, page: 2 }))).toEqual({
      entries: [],
      hasNextPage: false,
      readTo: undefined,
    });
    expect(empty.requests[0]?.variables).toEqual({
      userId: 1,
      page: 2,
      perPage: 50,
    });
    expect(empty.requests[0]?.query).toContain(
      'activities(userId: $userId, mediaId: $mediaId, type: MEDIA_LIST, sort: ID_DESC)',
    );
    expect(empty.requests[0]?.query).toContain('Page(page: $page, perPage: $perPage)');

    const filtered = stub({
      Page: {
        pageInfo: { hasNextPage: true },
        activities: [
          {
            id: 5002,
            status: 'watched episode',
            progress: '1',
            createdAt: 1_752_000_100,
            media: media(21),
          },
          {
            id: 5001,
            status: 'plans to watch',
            progress: null,
            createdAt: 1_752_000_000,
            media: media(21),
          },
        ],
      },
    });
    const page = await Effect.runPromise(getListActivity(filtered.deps, { viewerId: 1, page: 1 }));
    expect(page.hasNextPage).toBe(true);
    expect(page.entries).toHaveLength(1);
    expect(page.readTo).toBe(new Date(1_752_000_000 * 1000).toISOString());

    const narrowed = stub({
      Page: {
        pageInfo: null,
        activities: [
          null,
          {
            id: 3,
            status: 'watched episode',
            progress: '4',
            createdAt: null,
            media: media(9),
          },
          {
            id: 2,
            status: 'watched episode',
            progress: '3',
            createdAt: 1_752_000_000,
            media: media(9),
          },
        ],
      },
    });
    const result = await Effect.runPromise(
      getListActivity(narrowed.deps, {
        viewerId: 1,
        page: 1,
        perPage: 10,
        mediaId: 9,
      }),
    );
    expect(narrowed.requests[0]?.variables).toEqual({
      userId: 1,
      mediaId: 9,
      page: 1,
      perPage: 10,
    });
    expect(result.entries.map((entry) => entry.id)).toEqual(['anilist-3', 'anilist-2']);
    expect(result.hasNextPage).toBe(false);
    expect(result.readTo).toBe(new Date(1_752_000_000 * 1000).toISOString());
  });
});

describe('getSeasonalAnime', () => {
  test('sends only the chosen format filter and maps airing items to their next episode', async () => {
    const filters = [
      ['MOVIE', { format: 'MOVIE' }],
      ['TV', { formatNot: 'MOVIE' }],
      ['ALL', {}],
      [undefined, {}],
    ] as const;
    for (const [format, filter] of filters) {
      const { deps, requests } = stub({ Page: null });
      expect(await Effect.runPromise(getSeasonalAnime(deps, { year: 2026, format }))).toEqual({
        items: [],
        hasNextPage: false,
        nextAiring: {},
      });
      expect(requests[0]?.variables).toEqual({
        page: 1,
        perPage: 30,
        seasonYear: 2026,
        ...filter,
      });
    }

    for (const pageInfo of [{ hasNextPage: false }, undefined]) {
      const { deps } = stub({ Page: { pageInfo, media: [] } });
      expect(await Effect.runPromise(getSeasonalAnime(deps, { year: 2026 }))).toEqual({
        items: [],
        hasNextPage: false,
        nextAiring: {},
      });
    }

    const { deps, requests } = stub({
      Page: {
        pageInfo: { hasNextPage: true },
        media: [
          null,
          media(1, {
            nextAiringEpisode: { episode: 5, airingAt: 1_752_000_000 },
          }),
          media(2),
        ],
      },
    });
    const result = await Effect.runPromise(
      getSeasonalAnime(deps, {
        season: 'SUMMER',
        year: 2026,
        limit: 12,
        page: 3,
      }),
    );
    expect(requests[0]?.variables).toEqual({
      page: 3,
      perPage: 12,
      season: 'SUMMER',
      seasonYear: 2026,
    });
    expect(requests[0]?.query).toContain('isAdult: false');
    expect(requests[0]?.query).toContain('format_not: $formatNot, sort: POPULARITY_DESC');
    expect(requests[0]?.authorization).toBeNull();
    expect(result.items.map((item) => item.id)).toEqual(['anilist-1', 'anilist-2']);
    expect(result.hasNextPage).toBe(true);
    expect(result.nextAiring).toEqual({
      'anilist-1': {
        episode: 5,
        airingAt: new Date(1_752_000_000 * 1000).toISOString(),
      },
    });
  });
});

describe('searchAniListStaff and searchAniListStudio', () => {
  test('keep hits with an id and a name, native name as fallback, and honour the limit', async () => {
    const people = stub({
      Page: {
        staff: [
          null,
          { id: null, name: { full: 'Nobody' } },
          { id: 1, name: { full: null, native: '宮崎駿' }, image: null },
          { id: 2, name: null },
          { id: 3, name: { full: null, native: null } },
          {
            id: 4,
            name: { full: 'Hayao Miyazaki' },
            image: { medium: 'm.png' },
          },
        ],
      },
    });
    expect(await Effect.runPromise(searchAniListStaff(people.deps, { name: 'Miyazaki' }))).toEqual([
      { id: 1, name: '宮崎駿', image: undefined },
      { id: 4, name: 'Hayao Miyazaki', image: 'm.png' },
    ]);
    expect(people.requests[0]?.variables).toEqual({
      search: 'Miyazaki',
      perPage: 5,
    });
    expect(people.requests[0]?.query).toContain(
      'staff(search: $search) { id name { full native } image { medium } }',
    );

    const noPeople = stub({ Page: null });
    expect(
      await Effect.runPromise(searchAniListStaff(noPeople.deps, { name: 'x', limit: 2 })),
    ).toEqual([]);
    expect(noPeople.requests[0]?.variables).toEqual({
      search: 'x',
      perPage: 2,
    });

    const studios = stub({
      Page: {
        studios: [
          null,
          { id: null, name: 'Ghost' },
          { id: 5, name: null },
          { id: 6, name: 'MAPPA' },
        ],
      },
    });
    expect(await Effect.runPromise(searchAniListStudio(studios.deps, { name: 'MAPPA' }))).toEqual([
      { id: 6, name: 'MAPPA' },
    ]);
    expect(studios.requests[0]?.variables).toEqual({
      search: 'MAPPA',
      perPage: 5,
    });
    expect(studios.requests[0]?.query).toContain('studios(search: $search) { id name }');
    expect(
      await Effect.runPromise(searchAniListStudio(stub({ Page: null }).deps, { name: 'x' })),
    ).toEqual([]);
  });
});

describe('getAniListStaff', () => {
  const staff = (extra: Record<string, unknown>) => ({
    id: 42,
    name: { full: 'Mayumi Tanaka', native: '田中真弓' },
    image: { large: 'big.png' },
    description: 'Born in <i>Tokyo</i>.<br>See [site](https://example.com)',
    dateOfBirth: { year: 1955, month: 1, day: 5 },
    dateOfDeath: null,
    homeTown: 'Tokyo',
    primaryOccupations: [null, 'Director'],
    characterMedia: {
      edges: [
        null,
        { node: null, characters: [{ name: { full: 'Ghost' } }] },
        {
          node: media(1, { seasonYear: 1999 }),
          characters: [{ name: { full: 'Luffy' } }, null, { name: null }, { name: { full: null } }],
        },
        {
          node: media(1, { seasonYear: 1999 }),
          characters: [{ name: { full: 'Luffy' } }],
        },
        {
          node: media(1, { seasonYear: 1999 }),
          characters: [{ name: { full: 'Zoro' } }],
        },
        { node: media(2), characters: [{ name: { full: 'Sanji' } }] },
        { node: media(2), characters: null },
        { node: media(3), characters: null },
        {
          node: media(3),
          characters: [{ name: { full: 'Nami' } }, { name: { full: 'Robin' } }],
        },
        { node: media(6), characters: [] },
      ],
    },
    staffMedia: {
      edges: [
        null,
        { node: null, staffRole: 'Ghost' },
        { node: media(4), staffRole: 'Director' },
        { node: media(5), staffRole: null },
      ],
    },
    ...extra,
  });

  test('builds the profile and its credit rows, known-for row first', async () => {
    const { deps, requests } = stub({ Staff: staff({}) });

    const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));

    expect(requests[0]?.variables).toEqual({ id: 42, perPage: 25 });
    expect(requests[0]?.query).toContain('Staff(id: $id)');
    expect(requests[0]?.query).toContain('staffMedia(sort: START_DATE_DESC, perPage: $perPage)');
    expect(result.person).toEqual({
      anilistId: 42,
      name: 'Mayumi Tanaka',
      headshot: 'big.png',
      headshotFull: 'big.png',
      biography: 'Born in Tokyo.\nSee site',
      biographyMarkdown: 'Born in Tokyo.\nSee [site](https://example.com)',
      birthday: '1955-01-05',
      birthplace: 'Tokyo',
      knownForDepartment: 'Director',
    });
    expect(
      result.rows.map((row) => ({
        role: row.role,
        items: row.items.map((item) => item.id),
        details: row.details,
        roles: row.roles,
      })),
    ).toEqual([
      {
        role: 'Director',
        items: ['anilist-4', 'anilist-5'],
        details: { 'anilist-4': 'Director' },
        roles: { 'anilist-4': 'Director' },
      },
      {
        role: 'Acting',
        items: ['anilist-1', 'anilist-2', 'anilist-3', 'anilist-6'],
        details: {
          'anilist-1': '1999 · Luffy, Zoro',
          'anilist-2': 'Sanji',
          'anilist-3': 'Nami, Robin',
        },
        roles: {
          'anilist-1': 'Luffy, Zoro',
          'anilist-2': 'Sanji',
          'anilist-3': 'Nami, Robin',
        },
      },
    ]);
  });

  test('orders rows by occupation, keeps biography Markdown, drops incomplete dates, and fails on a missing record', async () => {
    for (const occupation of ['Actor', 'Voice Actor']) {
      const { deps } = stub({
        Staff: staff({ primaryOccupations: [occupation] }),
      });
      const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));
      expect(result.rows.map((row) => row.role)).toEqual(['Acting', occupation]);
    }

    for (const [description, biography, markdown] of [
      [
        '[Website](https://example.com) | [Twitter](https://x.com/baku)<br><br>An animator.',
        'Website | Twitter\n\nAn animator.',
        '[Website](https://example.com) | [Twitter](https://x.com/baku)\n\nAn animator.',
      ],
      [
        "__Agency:__ I'm Enterprise<br>*Voice actor.*",
        "__Agency:__ I'm Enterprise\n*Voice actor.*",
        "__Agency:__ I'm Enterprise\n*Voice actor.*",
      ],
    ]) {
      const { person } = await Effect.runPromise(
        getAniListStaff(stub({ Staff: staff({ description }) }).deps, { id: 42 }),
      );
      expect({
        description,
        biography: person.biography,
        markdown: person.biographyMarkdown,
      }).toEqual({ description, biography, markdown });
    }

    const bare = await Effect.runPromise(
      getAniListStaff(
        stub({
          Staff: {
            id: 42,
            name: { full: null, native: '田中真弓' },
            description: null,
            homeTown: null,
            staffMedia: {
              edges: [{ node: media(4), staffRole: 'Key Animation' }],
            },
          },
        }).deps,
        { id: 42 },
      ),
    );
    expect(bare.person).toEqual({
      anilistId: 42,
      name: '田中真弓',
      headshot: '',
      headshotFull: '',
    });
    expect(bare.rows.map((row) => row.role)).toEqual(['Credits']);

    for (const date of [
      { month: 1, day: 2 },
      { year: 2000, day: 2 },
      { year: 2000, month: 1 },
    ]) {
      const { deps } = stub({
        Staff: {
          id: 42,
          name: null,
          description: '<br>',
          dateOfBirth: date,
          dateOfDeath: date,
        },
      });
      const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));
      expect(result.person).toEqual({
        anilistId: 42,
        name: '',
        headshot: '',
        headshotFull: '',
      });
      expect(result.rows).toEqual([]);
    }

    const dead = await Effect.runPromise(
      getAniListStaff(
        stub({
          Staff: { id: 42, dateOfDeath: { year: 2020, month: 11, day: 3 } },
        }).deps,
        { id: 42 },
      ),
    );
    expect(dead.person.deathday).toBe('2020-11-03');

    const error = await Effect.runPromise(
      Effect.flip(getAniListStaff(stub({ Staff: null }).deps, { id: 42 })),
    );
    expect(error).toBeInstanceOf(ProviderDecodeError);
    expect(error).toMatchObject({ provider: 'anilist' });
  });
});

describe('media searches', () => {
  test('searchMedia and searchAnimeFilms scope by type and format, with a default page size', async () => {
    for (const [type, scope] of [
      ['ANIME', 'media(search: $search, type: ANIME, sort: SEARCH_MATCH)'],
      ['MANGA', 'media(search: $search, type: MANGA, sort: SEARCH_MATCH)'],
    ] as const) {
      const { deps, requests } = stub({ Page: { media: [] } });
      await Effect.runPromise(searchMedia(deps, { query: 'frieren', type }));
      expect(requests).toHaveLength(1);
      expect(requests[0]?.query).toContain(scope);
    }

    const all = stub({ Page: { media: [null, media(1)] } });
    expect(
      (await Effect.runPromise(searchMedia(all.deps, { query: 'frieren' }))).map((item) => item.id),
    ).toEqual(['anilist-1']);
    expect(all.requests[0]?.variables).toEqual({
      search: 'frieren',
      perPage: 20,
    });
    expect(all.requests[0]?.query).toContain('media(search: $search, sort: SEARCH_MATCH)');

    const limited = stub({ Page: null });
    expect(await Effect.runPromise(searchMedia(limited.deps, { query: 'x', limit: 3 }))).toEqual(
      [],
    );
    expect(limited.requests[0]?.variables).toEqual({ search: 'x', perPage: 3 });

    const films = stub({
      Page: { media: [null, media(1, { format: 'MOVIE' })] },
    });
    expect(
      (await Effect.runPromise(searchAnimeFilms(films.deps, { query: 'chao' }))).map(
        (item) => item.id,
      ),
    ).toEqual(['anilist-1']);
    expect(films.requests[0]?.variables).toEqual({
      search: 'chao',
      perPage: 10,
    });
    expect(films.requests[0]?.query).toContain(
      'media(search: $search, type: ANIME, format: MOVIE, sort: SEARCH_MATCH)',
    );

    const noFilms = stub({ Page: null });
    expect(
      await Effect.runPromise(searchAnimeFilms(noFilms.deps, { query: 'x', limit: 4 })),
    ).toEqual([]);
    expect(noFilms.requests[0]?.variables).toEqual({ search: 'x', perPage: 4 });
  });

  test('searchReadingWorks collects every title and staff name of each manga', async () => {
    const { deps, requests } = stub({
      Page: {
        media: [
          null,
          {
            id: 1,
            format: 'NOVEL',
            volumes: 3,
            title: { romaji: 'Romaji', english: null, native: '' },
            synonyms: [null, 'Alias'],
            staff: {
              nodes: [
                {
                  name: { full: 'Author', native: null, alternative: ['Pen'] },
                },
              ],
            },
          },
          {
            id: 2,
            format: null,
            volumes: null,
            title: null,
            synonyms: null,
            staff: null,
          },
        ],
      },
    });
    expect(await Effect.runPromise(searchReadingWorks(deps, { query: 'mushoku' }))).toEqual([
      {
        id: 1,
        format: 'NOVEL',
        volumes: 3,
        titles: ['Romaji', 'Alias'],
        staff: ['Author', 'Pen'],
      },
      { id: 2, format: null, volumes: null, titles: [], staff: [] },
    ]);
    expect(requests[0]?.variables).toEqual({ search: 'mushoku' });
    expect(requests[0]?.query).toContain('media(search: $search, type: MANGA, sort: SEARCH_MATCH)');
    expect(requests[0]?.query).toContain(
      'staff(perPage: 25) { nodes { name { full native alternative } } }',
    );
    expect(
      await Effect.runPromise(searchReadingWorks(stub({ Page: null }).deps, { query: 'x' })),
    ).toEqual([]);
  });
});

describe('getSeriesNeighbours', () => {
  const edge = (
    relationType: string,
    id: number,
    type: string,
    format: string,
    episodes: number | null,
  ) => ({ relationType, node: { id, type, format, episodes } });

  test('picks the single TV or ONA prequel and lists later series, unknown when hidden', async () => {
    const { deps, requests } = stub({
      Media: {
        relations: {
          edges: [
            null,
            edge('PREQUEL', 1, 'ANIME', 'TV', 12),
            edge('PREQUEL', 7, 'ANIME', 'TV', null),
            edge('SEQUEL', 2, 'ANIME', 'ONA', null),
            edge('OTHER', 3, 'ANIME', 'TV', 13),
            edge('PREQUEL', 4, 'ANIME', 'MOVIE', 1),
            edge('PREQUEL', 6, 'ANIME', 'OVA', 2),
            edge('ADAPTATION', 5, 'MANGA', 'MANGA', null),
            { relationType: 'SIDE_STORY', node: null },
          ],
        },
      },
    });
    expect(await Effect.runPromise(getSeriesNeighbours(deps, { mediaId: 8 }))).toEqual({
      prequel: { id: 1, episodes: 12 },
      later: [2, 3],
      before: null,
    });
    expect(requests[0]?.variables).toEqual({ id: 8 });
    expect(requests[0]?.query).toContain(
      'relations { edges { relationType node { id type format episodes } } }',
    );

    const cases: {
      media: unknown;
      expected: {
        prequel: 'none' | { id: number; episodes: number } | null;
        later?: number[] | null;
        before?: number;
      };
    }[] = [
      {
        media: {
          relations: {
            edges: [
              edge('SEQUEL', 2, 'ANIME', 'TV', 12),
              edge('ADAPTATION', 5, 'MANGA', 'MANGA', null),
            ],
          },
        },
        expected: { prequel: 'none', later: [2] },
      },
      { media: { relations: { edges: [] } }, expected: { prequel: 'none' } },
      { media: null, expected: { prequel: null, later: null } },
      { media: { relations: null }, expected: { prequel: null, later: null } },
      {
        media: {
          relations: { edges: [{ relationType: 'SEQUEL', node: null }] },
        },
        expected: { prequel: 'none', later: null },
      },
      {
        media: { relations: { edges: [edge('OTHER', 1, 'ANIME', 'TV', 12)] } },
        expected: { prequel: null },
      },
      {
        media: {
          relations: { edges: [{ relationType: 'PREQUEL', node: null }] },
        },
        expected: { prequel: null },
      },
      {
        media: {
          relations: { edges: [edge('PREQUEL', 1, 'ANIME', 'TV', 12)] },
        },
        expected: { prequel: { id: 1, episodes: 12 }, before: 1 },
      },
      {
        media: {
          relations: { edges: [edge('PREQUEL', 195448, 'ANIME', 'SPECIAL', 2)] },
        },
        expected: { prequel: null, before: 195448 },
      },
      {
        media: {
          relations: {
            edges: [edge('PREQUEL', 1, 'ANIME', 'TV', 12), edge('PREQUEL', 2, 'ANIME', 'MOVIE', 1)],
          },
        },
        expected: { prequel: { id: 1, episodes: 12 }, before: 1 },
      },
      {
        media: {
          relations: {
            edges: [edge('PREQUEL', 1, 'ANIME', 'TV', 12), { relationType: 'PREQUEL', node: null }],
          },
        },
        expected: { prequel: { id: 1, episodes: 12 } },
      },
    ];
    for (const [row, { media: data, expected }] of cases.entries()) {
      const result = await Effect.runPromise(
        getSeriesNeighbours(stub({ Media: data }).deps, { mediaId: 1 }),
      );
      expect({ row, before: result.before }).toEqual({ row, before: expected.before ?? null });
      expect({ row, prequel: result.prequel }).toEqual({ row, prequel: expected.prequel });
      if (expected.later !== undefined) expect(result.later).toEqual(expected.later);
    }
  });
});

describe('getEntryState', () => {
  test('reads an entry against its chapter, volume or episode count, normalizing bare fields', async () => {
    const manga = stub({
      Media: {
        type: 'MANGA',
        episodes: null,
        chapters: 100,
        volumes: 10,
        mediaListEntry: {
          id: 5,
          status: 'CURRENT',
          progress: null,
          progressVolumes: null,
          repeat: null,
          score: null,
          notes: null,
          startedAt: null,
          customLists: { Favourites: true, Rewatching: false },
        },
      },
    });
    expect(await Effect.runPromise(getEntryState(manga.deps, { mediaId: 3 }))).toEqual({
      total: 100,
      volumes: 10,
      entry: {
        id: 5,
        status: 'CURRENT',
        progress: 0,
        progressVolumes: 0,
        repeat: 0,
        score: 0,
        notes: null,
        startedAt: null,
        completedAt: null,
        customLists: ['Favourites'],
      },
    });
    expect(manga.requests[0]?.variables).toEqual({ mediaId: 3 });
    expect(manga.requests[0]?.query).toContain(
      'mediaListEntry { id status progress progressVolumes repeat score notes startedAt { year month day } completedAt { year month day } customLists }',
    );

    const filled = stub({
      Media: {
        type: 'ANIME',
        episodes: 12,
        mediaListEntry: {
          id: 88_215,
          status: 'PLANNING',
          progress: 0,
          repeat: 0,
          score: 8.5,
          notes: 'recommended by a friend',
          startedAt: { year: 2026, month: null, day: null },
          customLists: { Rewatching: false, 'Winter 2026': true },
        },
      },
    });
    expect((await Effect.runPromise(getEntryState(filled.deps, { mediaId: 3 }))).entry).toEqual({
      id: 88_215,
      status: 'PLANNING',
      progress: 0,
      progressVolumes: 0,
      repeat: 0,
      score: 8.5,
      notes: 'recommended by a friend',
      startedAt: { year: 2026, month: null, day: null },
      completedAt: null,
      customLists: ['Winter 2026'],
    });

    const anime = await Effect.runPromise(
      getEntryState(
        stub({
          Media: {
            type: 'ANIME',
            episodes: 12,
            chapters: null,
            mediaListEntry: {
              id: null,
              status: 'COMPLETED',
              customLists: ['Rewatching', 3, null],
            },
          },
        }).deps,
        { mediaId: 3 },
      ),
    );
    expect(anime.total).toBe(12);
    expect(anime.volumes).toBeNull();
    expect(anime.entry?.id).toBeNull();
    expect(anime.entry?.customLists).toEqual(['Rewatching']);

    for (const customLists of [null, 'Rewatching']) {
      const { deps } = stub({
        Media: {
          type: 'ANIME',
          mediaListEntry: { status: 'CURRENT', customLists },
        },
      });
      expect(
        (await Effect.runPromise(getEntryState(deps, { mediaId: 3 }))).entry?.customLists,
      ).toEqual([]);
    }

    expect(
      await Effect.runPromise(getEntryState(stub({ Media: null }).deps, { mediaId: 3 })),
    ).toEqual({
      total: null,
      volumes: null,
      entry: null,
    });
  });
});
