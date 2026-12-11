import { describe, expect, test } from 'bun:test';

import {
  normalizeCalendarMovieRow,
  normalizeCalendarShowRow,
  normalizeCastEntry,
  normalizeCrew,
  normalizeHistoryItem,
  normalizeMediaImages,
  normalizeMovie,
  normalizeSearchResult,
  normalizeSeason,
  normalizeStudio,
  normalizeWatchedMovie,
  normalizeWatchedProgress,
  normalizeWatchedShow,
  normalizeWatchlistRow,
  orderSeasons,
  type TraktCastEntry,
  type TraktCrewEntry,
  type TraktHistoryItem,
  type TraktMovie,
  type TraktShow,
  type TraktShowProgress,
  type TraktWatchedMovie,
  type TraktWatchedShow,
} from './normalize';

function person(id: number, name: string, headshot?: string) {
  return {
    name,
    ids: { trakt: id },
    ...(headshot != null ? { images: { headshot: [headshot] } } : {}),
  };
}

test('cast entries and studios carry characters, headshots and ids', () => {
  const entry: TraktCastEntry = {
    characters: ['Sherlock Holmes', 'Narrator'],
    person: person(42, 'Henry Cavill', 'walter.trakt.tv/people/42/headshot.jpg'),
  };
  expect(normalizeCastEntry(entry)).toEqual({
    id: 'trakt-person-42',
    name: 'Henry Cavill',
    character: 'Sherlock Holmes, Narrator',
    headshot: 'https://walter.trakt.tv/people/42/headshot.jpg',
  });

  const legacy = normalizeCastEntry({
    character: 'Enola',
    person: person(7, 'Millie Bobby Brown'),
  });
  expect(legacy.character).toBe('Enola');
  expect(legacy.headshot).toBe('');

  expect(
    normalizeCastEntry({ person: { name: 'Ginko', ids: { slug: 'ginko', tmdb: 5 } } }),
  ).toStrictEqual({
    id: 'trakt-person-ginko',
    name: 'Ginko',
    character: '',
    headshot: '',
    tmdbId: 5,
  });
  expect(normalizeCastEntry({ character: 'Ginko', person: person(1, 'Joe') })).toStrictEqual({
    id: 'trakt-person-1',
    name: 'Joe',
    character: 'Ginko',
    headshot: '',
  });

  expect(
    normalizeStudio({ name: 'A24', ids: { trakt: 5, slug: 'a24', tmdb: 41077 } }),
  ).toStrictEqual({ id: 'trakt-studio-5', name: 'A24', tmdbId: 41077 });
  expect(normalizeStudio({ name: 'A24', ids: { slug: 'a24' } })).toStrictEqual({
    id: 'trakt-studio-a24',
    name: 'A24',
  });
});

describe('normalizeCrew', () => {
  const director: TraktCrewEntry = {
    jobs: ['Director'],
    person: person(1, 'Harry Bradbeer'),
  };
  const credit = (id: number, job: string) => [{ jobs: [job], person: person(id, `P${id}`) }];

  test('bills movies by key jobs then department order, and series by creators, writers, directors, production', () => {
    const movieCrew = normalizeCrew(
      {
        'made-up-department': [{ jobs: ['Wrangler'], person: person(3, 'Zed Last') }],
        editing: [{ jobs: ['Editor'], person: person(2, 'Adam Bosman') }],
        production: [{ jobs: ['Producer'], person: person(4, 'Producer') }],
        camera: [{ jobs: ['Director of Photography'], person: person(5, 'DP') }],
        directing: [director],
      },
      'MOVIE',
    );
    expect(movieCrew.map((member) => member.name)).toEqual([
      'Harry Bradbeer',
      'DP',
      'Adam Bosman',
      'Producer',
      'Zed Last',
    ]);

    const unranked = normalizeCrew(
      {
        unknown: credit(10, 'Caterer'),
        'visual effects': credit(9, 'VFX Supervisor'),
        'costume & wardrobe': credit(8, 'Seamstress'),
        art: credit(7, 'Set Decorator'),
        sound: credit(6, 'Foley Artist'),
        camera: credit(5, 'Grip'),
        editing: credit(4, 'Colorist'),
        production: credit(3, 'Producer'),
        writing: credit(2, 'Novel'),
        directing: credit(1, 'Assistant Director'),
      },
      'MOVIE',
    );
    expect(unranked.map((member) => member.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `trakt-person-${index + 1}`),
    );

    const seriesCrew = normalizeCrew(
      {
        directing: [director],
        writing: [{ jobs: ['Writer'], person: person(2, 'Jesse Armstrong') }],
        'created by': [{ jobs: ['Creator'], person: person(3, 'Phoebe Waller-Bridge') }],
      },
      'TV',
    );
    expect(seriesCrew.map((member) => member.name)).toEqual([
      'Phoebe Waller-Bridge',
      'Jesse Armstrong',
      'Harry Bradbeer',
    ]);

    const seriesProduction = normalizeCrew(
      { production: credit(2, 'Producer'), directing: credit(1, 'Director') },
      'TV',
    );
    expect(seriesProduction.map((member) => member.id)).toEqual([
      'trakt-person-1',
      'trakt-person-2',
    ]);
  });

  test('merges one person across departments, reads legacy `job`, and tolerates empty crews', () => {
    const merged = normalizeCrew(
      {
        directing: [director],
        writing: [{ jobs: ['Writer', 'Director'], person: person(1, 'Harry Bradbeer') }],
      },
      'MOVIE',
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].job).toBe('Director, Writer');

    expect(
      normalizeCrew(
        { camera: [{ job: 'Director of Photography', person: person(9, 'Giles Nuttgens') }] },
        'MOVIE',
      )[0].job,
    ).toBe('Director of Photography');

    expect(normalizeCrew(undefined, 'MOVIE')).toEqual([]);
    expect(
      normalizeCrew(
        {
          directing: undefined,
          camera: [{ person: person(1, 'Ann') }],
          writing: [{ job: 'Writer', person: { name: 'Ann', ids: { trakt: 1, tmdb: 11 } } }],
          sound: [{ person: person(2, 'Bo') }],
        },
        'TV',
      ),
    ).toStrictEqual([
      { id: 'trakt-person-1', name: 'Ann', job: 'Writer', headshot: '', tmdbId: 11 },
      { id: 'trakt-person-2', name: 'Bo', job: '', headshot: '' },
    ]);
  });
});

test('normalizeSearchResult types movie and show rows and drops rows without a matching payload', () => {
  const NOW = '2026-07-10T12:00:00.000Z';
  const movie: TraktMovie = {
    title: 'Perfect Blue',
    year: 1997,
    ids: { trakt: 100, tmdb: 10494 },
    images: { poster: ['walter.trakt.tv/movies/100/poster.jpg'] },
  };
  const show: TraktShow = {
    title: 'Monogatari',
    year: 2009,
    ids: { trakt: 200, tmdb: 46004 },
    aired_episodes: 15,
  };

  expect(normalizeSearchResult({ type: 'movie', movie }, NOW)).toMatchObject({
    id: 'trakt-100',
    title: 'Perfect Blue',
    type: 'MOVIE',
    year: 1997,
    coverImage: 'https://walter.trakt.tv/movies/100/poster.jpg',
    lastUpdated: NOW,
    externalIds: { trakt: 100, tmdb: 10494 },
  });
  expect(normalizeSearchResult({ type: 'show', show }, NOW)).toMatchObject({
    id: 'trakt-200',
    type: 'TV',
    totalEpisodes: 15,
    externalIds: { trakt: 200, tmdb: 46004 },
  });
  expect(
    normalizeSearchResult({ type: 'show', show: { title: 'Mushishi', ids: {} } }, NOW),
  ).toStrictEqual({
    id: 'trakt-undefined',
    title: 'Mushishi',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: NOW,
    externalIds: {},
  });

  expect(normalizeSearchResult({ type: 'movie' }, NOW)).toBeNull();
  expect(normalizeSearchResult({ type: 'show', movie }, NOW)).toBeNull();
  expect(
    normalizeSearchResult({ type: 'episode', show: { title: 'Mushishi', ids: { trakt: 9 } } }, NOW),
  ).toBeNull();
});

test('normalizeMovie maps every field, leaves absent optionals out, and treats an empty release as none', () => {
  const NOW = '2026-07-10T12:00:00.000Z';
  const base: TraktMovie = { title: 'Dune', ids: { trakt: 7 } };

  expect(normalizeMovie({ ...base, released: '2026-12-18' }, NOW).releaseDate).toBe('2026-12-18');
  expect(normalizeMovie({ ...base, released: '' }, NOW).releaseDate).toBeUndefined();

  expect(
    normalizeMovie(
      {
        title: 'Dune',
        year: 2021,
        overview: 'Spice.',
        runtime: 155,
        genres: ['science-fiction'],
        released: '2021-10-22',
        ids: { trakt: 7, tmdb: 438631, tvdb: 1, imdb: 'tt1160419', slug: 'dune' },
        images: {
          poster: ['https://walter.trakt.tv/movies/7/poster.jpg'],
          fanart: ['walter.trakt.tv/movies/7/fanart.jpg'],
        },
      },
      NOW,
    ),
  ).toStrictEqual({
    id: 'trakt-7',
    title: 'Dune',
    coverImage: 'https://walter.trakt.tv/movies/7/poster.jpg',
    backdropImage: 'https://walter.trakt.tv/movies/7/fanart.jpg',
    overview: 'Spice.',
    year: 2021,
    runtime: 155,
    genres: ['science-fiction'],
    releaseDate: '2021-10-22',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: NOW,
    externalIds: { trakt: 7, tmdb: 438631, tvdb: 1, imdb: 'tt1160419' },
  });

  expect(normalizeMovie({ ...base, images: { fanart: [] } }, NOW)).toStrictEqual({
    id: 'trakt-7',
    title: 'Dune',
    coverImage: '',
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: NOW,
    externalIds: { trakt: 7 },
  });

  expect(
    normalizeMediaImages({
      images: { poster: ['https://cdn/p.jpg', 'second.jpg'], fanart: ['walter.trakt.tv/f.jpg'] },
    }),
  ).toStrictEqual({
    coverImage: 'https://cdn/p.jpg',
    backdropImage: 'https://walter.trakt.tv/f.jpg',
  });
  expect(normalizeMediaImages({})).toStrictEqual({ coverImage: '' });
  expect(normalizeMediaImages({ images: { fanart: [] } })).toStrictEqual({ coverImage: '' });
});

test('watched movies and shows carry plays or non-special episode counts and last_watched_at', () => {
  const watchedMovie: TraktWatchedMovie = {
    plays: 3,
    last_watched_at: '2026-07-01T21:30:00.000Z',
    last_updated_at: '2026-07-02T08:00:00.000Z',
    movie: {
      title: 'Perfect Blue',
      year: 1997,
      ids: { trakt: 100, tmdb: 10494 },
      images: { poster: ['walter.trakt.tv/movies/100/poster.jpg'] },
    },
  };
  expect(normalizeWatchedMovie(watchedMovie)).toMatchObject({
    id: 'trakt-100',
    title: 'Perfect Blue',
    type: 'MOVIE',
    currentProgress: 3,
    lastUpdated: '2026-07-01T21:30:00.000Z',
    externalIds: { trakt: 100, tmdb: 10494 },
  });

  const watchedShow: TraktWatchedShow = {
    plays: 12,
    last_watched_at: '2026-07-01T20:00:00.000Z',
    last_updated_at: '2026-07-01T20:00:00.000Z',
    show: {
      title: 'Saga of Tanya the Evil',
      ids: { trakt: 115 },
      aired_episodes: 12,
    },
    seasons: [
      {
        number: 0,
        episodes: Array.from({ length: 10 }, (_, index) => ({
          number: index + 1,
          last_watched_at: '2026-07-01T20:00:00.000Z',
        })),
      },
      {
        number: 1,
        episodes: [
          { number: 1, last_watched_at: '2026-07-01T20:00:00.000Z' },
          { number: 2, last_watched_at: '2026-07-01T20:00:00.000Z' },
        ],
      },
    ],
  };
  const item = normalizeWatchedShow(watchedShow);
  expect(item.currentProgress).toBe(2);
  expect(item.totalEpisodes).toBe(12);

  expect(
    normalizeWatchedShow({
      plays: 0,
      last_watched_at: '2026-07-01T20:00:00.000Z',
      last_updated_at: '2026-07-02T20:00:00.000Z',
      show: { title: 'Mushishi', ids: { trakt: 9 } },
    }),
  ).toStrictEqual({
    id: 'trakt-9',
    title: 'Mushishi',
    coverImage: '',
    type: 'TV',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-01T20:00:00.000Z',
    externalIds: { trakt: 9 },
  });
});

test('seasons sort with specials last, label "Season N" or "Specials", sort episodes and drop empty optionals', () => {
  expect(
    orderSeasons([{ number: 0 }, { number: 2 }, { number: 1 }, { number: 0, extra: 1 }]).map(
      (s) => s.number,
    ),
  ).toEqual([1, 2, 0, 0]);

  const normalized = normalizeSeason({
    number: 1,
    ids: { trakt: 9 },
    episodes: [
      { season: 1, number: 2, title: 'Two', runtime: 45 },
      { season: 1, number: 1, title: '', runtime: 50, first_aired: '2022-01-01T00:00:00.000Z' },
    ],
  });
  expect(normalized.title).toBe('Season 1');
  expect(normalized.episodes[0]).toEqual({
    number: 1,
    title: 'Episode 1',
    firstAired: '2022-01-01T00:00:00.000Z',
    runtime: 50,
  });
  expect(normalized.episodes[1]).toEqual({ number: 2, title: 'Two', runtime: 45 });

  expect(normalizeSeason({ number: 0, ids: { trakt: 1 }, episodes: [] }).title).toBe('Specials');
  expect(
    normalizeSeason({
      number: 1,
      ids: {},
      episodes: [
        { season: 1, number: 1, title: 'A', overview: 'Plot.', first_aired: null },
        { season: 1, number: 2, title: 'B', overview: '', first_aired: '' },
        { season: 1, number: 3, title: 'C' },
      ],
    }).episodes,
  ).toStrictEqual([
    { number: 1, title: 'A', overview: 'Plot.' },
    { number: 2, title: 'B' },
    { number: 3, title: 'C' },
  ]);
  expect(normalizeSeason({ number: 1, ids: {} }).episodes).toEqual([]);
});

/**
 * `/shows/:id/progress/watched` response, copied verbatim from Trakt's API
 * blueprint (fixture from the real payload shape, never from our own
 * interfaces).
 * Note what it proves: episodes carry no `season`, and specials never appear
 * (the app doesn't send `specials=true`).
 */
const PROGRESS_PAYLOAD: TraktShowProgress = {
  aired: 8,
  completed: 6,
  last_watched_at: '2015-03-21T19:03:58.000Z',
  seasons: [
    {
      number: 1,
      episodes: [
        { number: 1, completed: true },
        { number: 2, completed: true },
        { number: 3, completed: true },
        { number: 4, completed: true },
        { number: 5, completed: true },
        { number: 6, completed: true },
        { number: 7, completed: false },
        { number: 8, completed: false },
      ],
    },
  ],
};

describe('normalizeWatchedProgress', () => {
  test('collects completed "S-E" keys, real watch instants, every aired episode, and the aired count only when present', () => {
    const result = normalizeWatchedProgress({
      seasons: [
        {
          number: 1,
          episodes: [
            { number: 1, completed: true, last_watched_at: '2026-09-01T20:00:00.000Z' },
            { number: 2, completed: 1 },
            { number: 3, completed: false, last_watched_at: '2026-09-02T20:00:00.000Z' },
          ],
        },
        {
          number: 2,
          episodes: [
            { number: 1, completed: 0 },
            { number: 2, completed: true },
          ],
        },
      ],
    });
    expect(result.watchedKeys).toEqual(new Set(['1-1', '1-2', '2-2']));
    expect(result.lastWatchedAt).toEqual({ '1-1': '2026-09-01T20:00:00.000Z' });
    expect(result.airedEpisodes).toEqual([
      { season: 1, number: 1 },
      { season: 1, number: 2 },
      { season: 1, number: 3 },
      { season: 2, number: 1 },
      { season: 2, number: 2 },
    ]);

    expect(normalizeWatchedProgress({ ...PROGRESS_PAYLOAD, aired: 12 }).aired).toBe(12);
    expect(normalizeWatchedProgress({ ...PROGRESS_PAYLOAD, aired: 0 }).aired).toBe(0);
    const { aired: _dropped, ...noAired } = PROGRESS_PAYLOAD;
    expect(normalizeWatchedProgress(noAired).aired).toBeUndefined();

    expect(
      normalizeWatchedProgress({
        seasons: [
          { number: 2 },
          {
            number: 1,
            episodes: [
              { number: 1, completed: true, last_watched_at: '' },
              { number: 2, completed: true, last_watched_at: null },
              { number: 3, completed: true },
            ],
          },
        ],
      }),
    ).toStrictEqual({
      watchedKeys: new Set(['1-1', '1-2', '1-3']),
      lastWatchedAt: {},
      airedEpisodes: [
        { season: 1, number: 1 },
        { season: 1, number: 2 },
        { season: 1, number: 3 },
      ],
    });
  });

  test('next_episode carries season, number, title and air instant; null means caught up; a blank air date is null', () => {
    expect(
      normalizeWatchedProgress({
        ...PROGRESS_PAYLOAD,
        next_episode: {
          season: 1,
          number: 7,
          title: 'Water',
          first_aired: '2015-04-19T01:00:00.000Z',
          runtime: 58,
        },
      }).nextEpisode,
    ).toEqual({
      season: 1,
      number: 7,
      title: 'Water',
      firstAired: '2015-04-19T01:00:00.000Z',
      runtime: 58,
    });

    const caughtUp = normalizeWatchedProgress({ ...PROGRESS_PAYLOAD, next_episode: null });
    expect(caughtUp.nextEpisode).toBeUndefined();
    expect(caughtUp.watchedKeys.has('1-6')).toBe(true);

    expect(
      normalizeWatchedProgress({
        next_episode: { season: 2, number: 1, title: 'TBA', first_aired: null },
      }).nextEpisode,
    ).toEqual({ season: 2, number: 1, title: 'TBA', firstAired: null });

    for (const title of [null, '']) {
      expect(
        normalizeWatchedProgress({
          next_episode: { season: 1, number: 2, title, first_aired: '', runtime: null },
        }).nextEpisode,
      ).toStrictEqual({ season: 1, number: 2, firstAired: null });
    }
    expect(
      normalizeWatchedProgress({ next_episode: { season: 1, number: 2 } }).nextEpisode?.firstAired,
    ).toBeNull();
  });
});

const row = (extra: Partial<TraktHistoryItem>): TraktHistoryItem => ({
  id: 1,
  watched_at: '2026-07-20T18:30:00.000Z',
  type: 'movie',
  ...extra,
});

test('normalizeHistoryItem keys entries by log id, maps episode rows to the show, and drops rows missing their payload', () => {
  const movie: TraktMovie = {
    title: 'Perfect Blue',
    year: 1997,
    ids: { trakt: 100, tmdb: 10494 },
    images: { poster: ['walter.trakt.tv/movies/100/poster.jpg'] },
  };
  const show: TraktShow = {
    title: 'Monogatari',
    year: 2009,
    ids: { trakt: 200, tmdb: 46004 },
    aired_episodes: 15,
  };

  const movieEntry = normalizeHistoryItem({
    id: 987654321,
    watched_at: '2026-07-20T18:30:00.000Z',
    action: 'watch',
    type: 'movie',
    movie,
  });
  expect(movieEntry).toMatchObject({
    id: 'trakt-987654321',
    provider: 'trakt',
    watchedAt: '2026-07-20T18:30:00.000Z',
  });
  expect(movieEntry?.item.type).toBe('MOVIE');
  expect(movieEntry?.item.id).toBe('trakt-100');
  expect(movieEntry?.episodes).toBeUndefined();
  expect(movieEntry?.season).toBeUndefined();

  const episodeEntry = normalizeHistoryItem({
    id: 42,
    watched_at: '2026-07-20T23:30:00.000Z',
    action: 'watch',
    type: 'episode',
    show,
    episode: { season: 2, number: 5, title: 'Nadeko Snake' },
  });
  expect(episodeEntry).toMatchObject({
    id: 'trakt-42',
    provider: 'trakt',
    season: 2,
    episodes: [5],
  });
  expect(episodeEntry?.item.type).toBe('TV');
  expect(episodeEntry?.item.id).toBe('trakt-200');

  expect(
    normalizeHistoryItem({
      id: 1,
      watched_at: '2026-07-20T18:30:00.000Z',
      type: 'person',
    } as unknown as TraktHistoryItem),
  ).toBeNull();

  const dune: TraktMovie = { title: 'Dune', ids: { trakt: 7 } };
  const mushishi: TraktShow = { title: 'Mushishi', ids: { trakt: 9 } };
  const episode = { season: 1, number: 2 };
  expect(normalizeHistoryItem(row({ type: 'movie', show: mushishi, episode }))).toBeNull();
  expect(
    normalizeHistoryItem(row({ type: 'show', movie: dune, show: mushishi, episode })),
  ).toBeNull();
  expect(normalizeHistoryItem(row({ type: 'episode', movie: dune, episode }))).toBeNull();
  expect(normalizeHistoryItem(row({ type: 'episode', show: mushishi }))).toBeNull();
  expect(
    normalizeHistoryItem(row({ type: 'episode', movie: dune, show: mushishi, episode }))?.item.id,
  ).toBe('trakt-9');
});

const NOW_ISO = '2026-07-27T12:00:00.000Z';

const CALENDAR_SHOW: TraktShow = {
  title: 'Frieren',
  year: 2023,
  ids: { trakt: 300, tmdb: 209867 },
  images: { poster: ['walter.trakt.tv/shows/300/poster.jpg'] },
};

const CALENDAR_MOVIE: TraktMovie = {
  title: 'Dune: Part Three',
  year: 2026,
  ids: { trakt: 400, tmdb: 1234 },
};

describe('normalizeCalendarShowRow', () => {
  const airing = '2026-07-29T01:00:00.000Z';
  const episode = { season: 1, number: 1 };

  test('pairs the show item with its episode, prefers the row air instant, and omits blank fields', () => {
    const entry = normalizeCalendarShowRow(
      {
        first_aired: airing,
        episode: { season: 2, number: 4, title: 'Aura the Guillotine', runtime: 24 },
        show: CALENDAR_SHOW,
      },
      NOW_ISO,
    );
    expect(entry?.item.id).toBe('trakt-300');
    expect(entry?.item.type).toBe('TV');
    expect(entry?.item.coverImage).toBe('https://walter.trakt.tv/shows/300/poster.jpg');
    expect(entry?.episode).toEqual({
      season: 2,
      number: 4,
      title: 'Aura the Guillotine',
      firstAired: airing,
      runtime: 24,
    });

    expect(
      normalizeCalendarShowRow(
        {
          first_aired: airing,
          episode: { season: 1, number: 1, first_aired: '2026-07-30T01:00:00.000Z' },
          show: CALENDAR_SHOW,
        },
        NOW_ISO,
      )?.episode.firstAired,
    ).toBe(airing);
    expect(
      normalizeCalendarShowRow(
        {
          episode: { season: 1, number: 1, first_aired: '2026-07-30T01:00:00.000Z' },
          show: CALENDAR_SHOW,
        },
        NOW_ISO,
      )?.episode.firstAired,
    ).toBe('2026-07-30T01:00:00.000Z');

    expect(
      normalizeCalendarShowRow(
        {
          first_aired: airing,
          episode: { season: 1, number: 1, title: '', runtime: null },
          show: CALENDAR_SHOW,
        },
        NOW_ISO,
      )?.episode,
    ).toEqual({ season: 1, number: 1, firstAired: airing });
    expect(
      normalizeCalendarShowRow(
        { first_aired: airing, episode: { ...episode, title: null }, show: CALENDAR_SHOW },
        NOW_ISO,
      )?.episode,
    ).toStrictEqual({ season: 1, number: 1, firstAired: airing });
  });

  test('drops malformed rows, unidentifiable shows and specials instead of throwing', () => {
    expect(normalizeCalendarShowRow({ first_aired: airing, episode }, NOW_ISO)).toBeNull();
    expect(
      normalizeCalendarShowRow(
        { first_aired: airing, episode, show: { title: 'Nameless', ids: {} } },
        NOW_ISO,
      ),
    ).toBeNull();
    expect(
      normalizeCalendarShowRow({ first_aired: airing, show: CALENDAR_SHOW }, NOW_ISO),
    ).toBeNull();
    expect(
      normalizeCalendarShowRow(
        { first_aired: airing, episode: { season: 1 }, show: CALENDAR_SHOW },
        NOW_ISO,
      ),
    ).toBeNull();
    expect(
      normalizeCalendarShowRow(
        {
          first_aired: airing,
          episode: { season: '1', number: 1 } as unknown as { season: number },
          show: CALENDAR_SHOW,
        },
        NOW_ISO,
      ),
    ).toBeNull();
    expect(normalizeCalendarShowRow({ episode, show: CALENDAR_SHOW }, NOW_ISO)).toBeNull();
    expect(
      normalizeCalendarShowRow({ first_aired: '', episode, show: CALENDAR_SHOW }, NOW_ISO),
    ).toBeNull();
    for (const show of [
      { ids: { trakt: 1 } },
      { title: '', ids: { trakt: 1 } },
      { title: 'No ids' },
    ] as TraktShow[]) {
      expect(normalizeCalendarShowRow({ first_aired: airing, episode, show }, NOW_ISO)).toBeNull();
    }
    expect(
      normalizeCalendarShowRow(
        { first_aired: airing, episode: { season: 0, number: 1 }, show: CALENDAR_SHOW },
        NOW_ISO,
      ),
    ).toBeNull();
  });
});

test('normalizeCalendarMovieRow fills only its own ReleaseCalendar slot and drops malformed rows', () => {
  const theatrical = normalizeCalendarMovieRow(
    { released: '2026-07-31', movie: CALENDAR_MOVIE },
    'theatrical',
    NOW_ISO,
  );
  expect(theatrical).toMatchObject({ kind: 'theatrical', date: '2026-07-31' });
  expect(theatrical?.item.id).toBe('trakt-400');
  expect(theatrical?.item.type).toBe('MOVIE');
  expect(theatrical?.item.releaseCalendar).toEqual({ theatrical: '2026-07-31' });

  expect(normalizeCalendarMovieRow({ movie: CALENDAR_MOVIE }, 'theatrical', NOW_ISO)).toBeNull();
  expect(
    normalizeCalendarMovieRow({ released: null, movie: CALENDAR_MOVIE }, 'theatrical', NOW_ISO),
  ).toBeNull();
  expect(
    normalizeCalendarMovieRow(
      { released: '2026-07-31T00:00:00.000Z', movie: CALENDAR_MOVIE },
      'theatrical',
      NOW_ISO,
    ),
  ).toBeNull();
  expect(normalizeCalendarMovieRow({ released: '2026-07-31' }, 'theatrical', NOW_ISO)).toBeNull();
  for (const movie of [
    { title: 'Untitled', ids: {} },
    { ids: { trakt: 1 } },
    { title: '', ids: { trakt: 1 } },
    { title: 'No ids' },
  ] as TraktMovie[]) {
    expect(
      normalizeCalendarMovieRow({ released: '2026-07-31', movie }, 'theatrical', NOW_ISO),
    ).toBeNull();
  }
});

test('normalizeWatchlistRow stamps listed_at, falls back to now, and drops a type/payload mismatch', () => {
  const NOW = '2026-07-10T12:00:00.000Z';
  const movie: TraktMovie = { title: 'Dune', ids: { trakt: 7 } };
  const show: TraktShow = { title: 'Mushishi', ids: { trakt: 9 } };
  const listed = '2026-01-01T00:00:00.000Z';

  expect(normalizeWatchlistRow({ type: 'movie', movie, listed_at: listed }, NOW)).toMatchObject({
    id: 'trakt-7',
    type: 'MOVIE',
    lastUpdated: listed,
  });
  expect(normalizeWatchlistRow({ type: 'show', show, listed_at: listed }, NOW)).toMatchObject({
    id: 'trakt-9',
    type: 'TV',
    lastUpdated: listed,
  });
  expect(normalizeWatchlistRow({ type: 'movie', movie, listed_at: '' }, NOW)?.lastUpdated).toBe(
    NOW,
  );
  expect(normalizeWatchlistRow({ type: 'movie', movie }, NOW)?.lastUpdated).toBe(NOW);

  expect(normalizeWatchlistRow({ type: 'movie', show }, NOW)).toBeNull();
  expect(normalizeWatchlistRow({ type: 'show', movie }, NOW)).toBeNull();
  expect(normalizeWatchlistRow({ type: 'season', movie, show }, NOW)).toBeNull();
});
