import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { HttpFetch } from '@/lib/http/types';
import type { TokenStore } from '@/lib/providers/token-store';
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

test('a filtered activity page retains AniList pagination', async () => {
  const media = { id: 21, type: 'ANIME', format: 'TV', title: { english: 'One Piece' } };
  const fetch: HttpFetch = async () =>
    Response.json({
      data: {
        Page: {
          pageInfo: { hasNextPage: true },
          activities: [
            { id: 5002, status: 'watched episode', progress: '1', createdAt: 1_752_000_100, media },
            { id: 5001, status: 'plans to watch', progress: null, createdAt: 1_752_000_000, media },
          ],
        },
      },
    });
  const tokens: TokenStore = {
    get: () => ({ accessToken: 'tok' }),
    set: () => {},
    clear: () => {},
  };

  const result = await Effect.runPromise(
    getListActivity({ fetch, tokens }, { viewerId: 1, page: 1 }),
  );

  expect(result.hasNextPage).toBe(true);
  expect(result.entries).toHaveLength(1);
  expect(result.readTo).toBe(new Date(1_752_000_000 * 1000).toISOString());
});

test.each([
  ['ANIME', 'media(search: $search, type: ANIME, sort: SEARCH_MATCH)'],
  ['MANGA', 'media(search: $search, type: MANGA, sort: SEARCH_MATCH)'],
] as const)('a %s title search asks AniList for that type alone', async (type, media) => {
  const bodies: string[] = [];
  const fetch: HttpFetch = async (_input, init) => {
    bodies.push(String(init?.body));
    return Response.json({ data: { Page: { media: [] } } });
  };
  const tokens: TokenStore = { get: () => null, set: () => {}, clear: () => {} };

  await Effect.runPromise(searchMedia({ fetch, tokens }, { query: 'frieren', type }));

  expect(bodies).toHaveLength(1);
  expect(JSON.parse(bodies[0] ?? '').query).toContain(media);
});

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
    tokens: { get: () => ({ accessToken: 'tok' }), set: () => {}, clear: () => {} },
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

describe('getCurrentAnime', () => {
  const entry = (id: number, updatedAt: number, status: string) => ({
    id: id * 10,
    status,
    progress: 2,
    updatedAt,
    media: media(id),
  });

  test('reads every list once per media, most recently updated first', async () => {
    const { deps, requests } = stub({
      MediaListCollection: {
        lists: [
          null,
          { entries: null },
          { entries: [null, entry(1, 100, 'CURRENT'), entry(2, 200, 'PLANNING')] },
          { entries: [entry(1, 300, 'PLANNING')] },
        ],
      },
    });

    const result = await Effect.runPromise(getCurrentAnime(deps, { viewerId: 7 }));

    expect(result.map((row) => [row.item.id, row.status, row.entryId])).toEqual([
      ['anilist-2', 'PLANNING', 20],
      ['anilist-1', 'CURRENT', 10],
    ]);
    expect(requests[0]?.variables).toEqual({ userId: 7 });
    expect(requests[0]?.query).toContain(
      'MediaListCollection(userId: $userId, type: ANIME, status_in: [CURRENT, PLANNING])',
    );
    expect(requests[0]?.query).toContain('title { english romaji native }');
    expect(MEDIA_FIELDS).toContain('description(asHtml: false)');
    expect(requests[0]?.query).toContain('nextAiringEpisode { episode airingAt }');
  });

  test('an empty collection is an empty list', async () => {
    const { deps } = stub({ MediaListCollection: null });

    expect(await Effect.runPromise(getCurrentAnime(deps, { viewerId: 7 }))).toEqual([]);
  });
});

describe('getCurrentManga', () => {
  test('keeps reading, rereading and planned manga, newest first', async () => {
    const { deps, requests } = stub({
      MediaListCollection: {
        lists: [
          {
            entries: [
              { id: 1, status: 'REPEATING', updatedAt: 100, media: media(1, { type: 'MANGA' }) },
              { id: 2, status: 'CURRENT', updatedAt: 300, media: media(2, { type: 'MANGA' }) },
              { id: 3, status: 'PLANNING', updatedAt: 200, media: media(3, { type: 'MANGA' }) },
            ],
          },
        ],
      },
    });

    const result = await Effect.runPromise(getCurrentManga(deps, { viewerId: 7 }));

    expect(result.map((row) => [row.item.id, row.status])).toEqual([
      ['anilist-2', 'CURRENT'],
      ['anilist-3', 'PLANNING'],
      ['anilist-1', 'REPEATING'],
    ]);
    expect(requests[0]?.variables).toEqual({ userId: 7 });
    expect(requests[0]?.query).toContain(
      'MediaListCollection(userId: $userId, type: MANGA, status_in: [CURRENT, REPEATING, PLANNING])',
    );
  });
});

describe('getListActivity', () => {
  test('sends the paging variables and drops the media filter when absent', async () => {
    const { deps, requests } = stub({ Page: null });

    const result = await Effect.runPromise(getListActivity(deps, { viewerId: 1, page: 2 }));

    expect(result).toEqual({ entries: [], hasNextPage: false, readTo: undefined });
    expect(requests[0]?.variables).toEqual({ userId: 1, page: 2, perPage: 50 });
    expect(requests[0]?.query).toContain(
      'activities(userId: $userId, mediaId: $mediaId, type: MEDIA_LIST, sort: ID_DESC)',
    );
    expect(requests[0]?.query).toContain('Page(page: $page, perPage: $perPage)');
  });

  test('narrows to one media and keeps only watch activity', async () => {
    const { deps, requests } = stub({
      Page: {
        pageInfo: null,
        activities: [
          null,
          { id: 3, status: 'watched episode', progress: '4', createdAt: null, media: media(9) },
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
      getListActivity(deps, { viewerId: 1, page: 1, perPage: 10, mediaId: 9 }),
    );

    expect(requests[0]?.variables).toEqual({ userId: 1, mediaId: 9, page: 1, perPage: 10 });
    expect(result.entries.map((entry) => entry.id)).toEqual(['anilist-3', 'anilist-2']);
    expect(result.hasNextPage).toBe(false);
    expect(result.readTo).toBe(new Date(1_752_000_000 * 1000).toISOString());
  });
});

describe('getSeasonalAnime', () => {
  test.each([
    ['MOVIE', { format: 'MOVIE' }],
    ['TV', { formatNot: 'MOVIE' }],
    ['ALL', {}],
    [undefined, {}],
  ] as const)('format %s sends only its own filter', async (format, filter) => {
    const { deps, requests } = stub({ Page: null });

    const result = await Effect.runPromise(getSeasonalAnime(deps, { year: 2026, format }));

    expect(result).toEqual({ items: [], hasNextPage: false, nextAiring: {} });

    expect(requests[0]?.variables).toEqual({ page: 1, perPage: 30, seasonYear: 2026, ...filter });
  });

  test('normalizes the page and maps each airing item to its next episode', async () => {
    const { deps, requests } = stub({
      Page: {
        pageInfo: { hasNextPage: true },
        media: [
          null,
          media(1, { nextAiringEpisode: { episode: 5, airingAt: 1_752_000_000 } }),
          media(2),
        ],
      },
    });

    const result = await Effect.runPromise(
      getSeasonalAnime(deps, { season: 'SUMMER', year: 2026, limit: 12, page: 3 }),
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
      'anilist-1': { episode: 5, airingAt: new Date(1_752_000_000 * 1000).toISOString() },
    });
  });

  test.each([{ hasNextPage: false }, undefined])(
    'pageInfo %p means no next page',
    async (pageInfo) => {
      const { deps } = stub({ Page: { pageInfo, media: [] } });

      const result = await Effect.runPromise(getSeasonalAnime(deps, { year: 2026 }));

      expect(result).toEqual({ items: [], hasNextPage: false, nextAiring: {} });
    },
  );
});

describe('searchAniListStaff', () => {
  test('keeps hits with an id and a name, native name as fallback', async () => {
    const { deps, requests } = stub({
      Page: {
        staff: [
          null,
          { id: null, name: { full: 'Nobody' } },
          { id: 1, name: { full: null, native: '宮崎駿' }, image: null },
          { id: 2, name: null },
          { id: 3, name: { full: null, native: null } },
          { id: 4, name: { full: 'Hayao Miyazaki' }, image: { medium: 'm.png' } },
        ],
      },
    });

    const result = await Effect.runPromise(searchAniListStaff(deps, { name: 'Miyazaki' }));

    expect(result).toEqual([
      { id: 1, name: '宮崎駿', image: undefined },
      { id: 4, name: 'Hayao Miyazaki', image: 'm.png' },
    ]);
    expect(requests[0]?.variables).toEqual({ search: 'Miyazaki', perPage: 5 });
    expect(requests[0]?.query).toContain(
      'staff(search: $search) { id name { full native } image { medium } }',
    );
  });

  test('a limit overrides the page size, and no page is no hits', async () => {
    const { deps, requests } = stub({ Page: null });

    expect(await Effect.runPromise(searchAniListStaff(deps, { name: 'x', limit: 2 }))).toEqual([]);
    expect(requests[0]?.variables).toEqual({ search: 'x', perPage: 2 });
  });
});

describe('searchAniListStudio', () => {
  test('keeps studios with an id and a name', async () => {
    const { deps, requests } = stub({
      Page: {
        studios: [
          null,
          { id: null, name: 'Ghost' },
          { id: 5, name: null },
          { id: 6, name: 'MAPPA' },
        ],
      },
    });

    const result = await Effect.runPromise(searchAniListStudio(deps, { name: 'MAPPA' }));

    expect(result).toEqual([{ id: 6, name: 'MAPPA' }]);
    expect(requests[0]?.variables).toEqual({ search: 'MAPPA', perPage: 5 });
    expect(requests[0]?.query).toContain('studios(search: $search) { id name }');
  });

  test('no page is no hits', async () => {
    const { deps } = stub({ Page: null });

    expect(await Effect.runPromise(searchAniListStudio(deps, { name: 'x' }))).toEqual([]);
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
        { node: media(1, { seasonYear: 1999 }), characters: [{ name: { full: 'Luffy' } }] },
        { node: media(1, { seasonYear: 1999 }), characters: [{ name: { full: 'Zoro' } }] },
        { node: media(2), characters: [{ name: { full: 'Sanji' } }] },
        { node: media(2), characters: null },
        { node: media(3), characters: null },
        { node: media(3), characters: [{ name: { full: 'Nami' } }, { name: { full: 'Robin' } }] },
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
        roles: { 'anilist-1': 'Luffy, Zoro', 'anilist-2': 'Sanji', 'anilist-3': 'Nami, Robin' },
      },
    ]);
  });

  test.each(['Actor', 'Voice Actor'])('a %s leads with the acting row', async (occupation) => {
    const { deps } = stub({ Staff: staff({ primaryOccupations: [occupation] }) });

    const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));

    expect(result.rows.map((row) => row.role)).toEqual(['Acting', occupation]);
  });

  test('a bare record has no optional fields and only the rows it has credits for', async () => {
    const { deps } = stub({
      Staff: {
        id: 42,
        name: { full: null, native: '田中真弓' },
        description: null,
        homeTown: null,
        staffMedia: { edges: [{ node: media(4), staffRole: 'Key Animation' }] },
      },
    });

    const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));

    expect(result.person).toEqual({
      anilistId: 42,
      name: '田中真弓',
      headshot: '',
      headshotFull: '',
    });
    expect(result.rows.map((row) => row.role)).toEqual(['Credits']);
  });

  test.each([[{ month: 1, day: 2 }], [{ year: 2000, day: 2 }], [{ year: 2000, month: 1 }]])(
    'an incomplete date %p is no date',
    async (date) => {
      const { deps } = stub({
        Staff: { id: 42, name: null, description: '<br>', dateOfBirth: date, dateOfDeath: date },
      });

      const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));

      expect(result.person).toEqual({ anilistId: 42, name: '', headshot: '', headshotFull: '' });
      expect(result.rows).toEqual([]);
    },
  );

  test('a complete death date pads month and day', async () => {
    const { deps } = stub({ Staff: { id: 42, dateOfDeath: { year: 2020, month: 11, day: 3 } } });

    const result = await Effect.runPromise(getAniListStaff(deps, { id: 42 }));

    expect(result.person.deathday).toBe('2020-11-03');
  });

  test('a missing staff record is a decode error', async () => {
    const { deps } = stub({ Staff: null });

    const error = await Effect.runPromise(Effect.flip(getAniListStaff(deps, { id: 42 })));

    expect(error).toBeInstanceOf(ProviderDecodeError);
    expect(error).toMatchObject({ provider: 'anilist' });
  });
});

describe('searchMedia', () => {
  test('searches every type with the default page size', async () => {
    const { deps, requests } = stub({ Page: { media: [null, media(1)] } });

    const result = await Effect.runPromise(searchMedia(deps, { query: 'frieren' }));

    expect(result.map((item) => item.id)).toEqual(['anilist-1']);
    expect(requests[0]?.variables).toEqual({ search: 'frieren', perPage: 20 });
    expect(requests[0]?.query).toContain('media(search: $search, sort: SEARCH_MATCH)');
  });

  test('a limit overrides the page size, and no page is no results', async () => {
    const { deps, requests } = stub({ Page: null });

    expect(await Effect.runPromise(searchMedia(deps, { query: 'x', limit: 3 }))).toEqual([]);
    expect(requests[0]?.variables).toEqual({ search: 'x', perPage: 3 });
  });
});

describe('searchReadingWorks', () => {
  test('collects every title and staff name of each manga', async () => {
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
            staff: { nodes: [{ name: { full: 'Author', native: null, alternative: ['Pen'] } }] },
          },
          { id: 2, format: null, volumes: null, title: null, synonyms: null, staff: null },
        ],
      },
    });

    const result = await Effect.runPromise(searchReadingWorks(deps, { query: 'mushoku' }));

    expect(result).toEqual([
      { id: 1, format: 'NOVEL', volumes: 3, titles: ['Romaji', 'Alias'], staff: ['Author', 'Pen'] },
      { id: 2, format: null, volumes: null, titles: [], staff: [] },
    ]);
    expect(requests[0]?.variables).toEqual({ search: 'mushoku' });
    expect(requests[0]?.query).toContain('media(search: $search, type: MANGA, sort: SEARCH_MATCH)');
    expect(requests[0]?.query).toContain(
      'staff(perPage: 25) { nodes { name { full native alternative } } }',
    );
  });

  test('no page is no works', async () => {
    const { deps } = stub({ Page: null });

    expect(await Effect.runPromise(searchReadingWorks(deps, { query: 'x' }))).toEqual([]);
  });
});

describe('searchAnimeFilms', () => {
  test('searches anime films with the default page size', async () => {
    const { deps, requests } = stub({ Page: { media: [null, media(1, { format: 'MOVIE' })] } });

    const result = await Effect.runPromise(searchAnimeFilms(deps, { query: 'chao' }));

    expect(result.map((item) => item.id)).toEqual(['anilist-1']);
    expect(requests[0]?.variables).toEqual({ search: 'chao', perPage: 10 });
    expect(requests[0]?.query).toContain(
      'media(search: $search, type: ANIME, format: MOVIE, sort: SEARCH_MATCH)',
    );
  });

  test('a limit overrides the page size, and no page is no results', async () => {
    const { deps, requests } = stub({ Page: null });

    expect(await Effect.runPromise(searchAnimeFilms(deps, { query: 'x', limit: 4 }))).toEqual([]);
    expect(requests[0]?.variables).toEqual({ search: 'x', perPage: 4 });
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

  test('picks the single TV or ONA prequel and lists every later series', async () => {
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

    const result = await Effect.runPromise(getSeriesNeighbours(deps, { mediaId: 8 }));

    expect(result).toEqual({ prequel: { id: 1, episodes: 12 }, later: [2, 3] });
    expect(requests[0]?.variables).toEqual({ id: 8 });
    expect(requests[0]?.query).toContain(
      'relations { edges { relationType node { id type format episodes } } }',
    );
  });

  test('an entry with only sequels and source material is the first series', async () => {
    const { deps } = stub({
      Media: {
        relations: {
          edges: [
            edge('SEQUEL', 2, 'ANIME', 'TV', 12),
            edge('ADAPTATION', 5, 'MANGA', 'MANGA', null),
          ],
        },
      },
    });

    expect(await Effect.runPromise(getSeriesNeighbours(deps, { mediaId: 1 }))).toEqual({
      prequel: 'none',
      later: [2],
    });
  });

  test.each([null, { relations: null }])(
    'unknown relations %p leave the cour order unknown',
    async (data) => {
      const { deps } = stub({ Media: data });

      expect(await Effect.runPromise(getSeriesNeighbours(deps, { mediaId: 1 }))).toEqual({
        prequel: null,
        later: null,
      });
    },
  );

  test('a hidden non-prequel relation leaves later cours unknown', async () => {
    const { deps } = stub({
      Media: {
        relations: {
          edges: [{ relationType: 'SEQUEL', node: null }],
        },
      },
    });

    expect(await Effect.runPromise(getSeriesNeighbours(deps, { mediaId: 1 }))).toEqual({
      prequel: 'none',
      later: null,
    });
  });
});

describe('getEntryState', () => {
  test('reads a manga entry against its chapter and volume counts', async () => {
    const { deps, requests } = stub({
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

    const result = await Effect.runPromise(getEntryState(deps, { mediaId: 3 }));

    expect(result).toEqual({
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
        customLists: ['Favourites'],
      },
    });
    expect(requests[0]?.variables).toEqual({ mediaId: 3 });
    expect(requests[0]?.query).toContain(
      'mediaListEntry { id status progress progressVolumes repeat score notes startedAt { year month day } customLists }',
    );
  });

  test('reads an anime entry against its episode count', async () => {
    const { deps } = stub({
      Media: {
        type: 'ANIME',
        episodes: 12,
        chapters: null,
        mediaListEntry: { id: null, status: 'COMPLETED', customLists: ['Rewatching', 3, null] },
      },
    });

    const result = await Effect.runPromise(getEntryState(deps, { mediaId: 3 }));

    expect(result.total).toBe(12);
    expect(result.volumes).toBeNull();
    expect(result.entry?.id).toBeNull();
    expect(result.entry?.customLists).toEqual(['Rewatching']);
  });

  test.each([null, 'Rewatching'])('custom lists %p are none', async (customLists) => {
    const { deps } = stub({
      Media: { type: 'ANIME', mediaListEntry: { status: 'CURRENT', customLists } },
    });

    const result = await Effect.runPromise(getEntryState(deps, { mediaId: 3 }));

    expect(result.entry?.customLists).toEqual([]);
  });

  test('no media is no entry', async () => {
    const { deps } = stub({ Media: null });

    expect(await Effect.runPromise(getEntryState(deps, { mediaId: 3 }))).toEqual({
      total: null,
      volumes: null,
      entry: null,
    });
  });
});
