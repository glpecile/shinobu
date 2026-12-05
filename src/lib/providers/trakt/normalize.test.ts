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
  type TraktShowSeason,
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

describe('normalizeCastEntry', () => {
  test('joins multiple characters and prefixes scheme-less headshots', () => {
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
  });

  test('falls back to legacy singular `character` and empty headshot', () => {
    const entry: TraktCastEntry = {
      character: 'Enola',
      person: person(7, 'Millie Bobby Brown'),
    };

    const normalized = normalizeCastEntry(entry);
    expect(normalized.character).toBe('Enola');
    expect(normalized.headshot).toBe('');
  });
});

describe('normalizeCrew', () => {
  const director: TraktCrewEntry = {
    jobs: ['Director'],
    person: person(1, 'Harry Bradbeer'),
  };

  test('bills movie jobs ahead of supporting departments', () => {
    const crew = normalizeCrew(
      {
        'made-up-department': [{ jobs: ['Wrangler'], person: person(3, 'Zed Last') }],
        editing: [{ jobs: ['Editor'], person: person(2, 'Adam Bosman') }],
        production: [{ jobs: ['Producer'], person: person(4, 'Producer') }],
        camera: [{ jobs: ['Director of Photography'], person: person(5, 'DP') }],
        directing: [director],
      },
      'MOVIE',
    );

    expect(crew.map((member) => member.name)).toEqual([
      'Harry Bradbeer',
      'DP',
      'Adam Bosman',
      'Producer',
      'Zed Last',
    ]);
  });

  test('bills a series by creators, then writers, then directors', () => {
    const crew = normalizeCrew(
      {
        directing: [director],
        writing: [{ jobs: ['Writer'], person: person(2, 'Jesse Armstrong') }],
        'created by': [{ jobs: ['Creator'], person: person(3, 'Phoebe Waller-Bridge') }],
      },
      'TV',
    );

    expect(crew.map((member) => member.name)).toEqual([
      'Phoebe Waller-Bridge',
      'Jesse Armstrong',
      'Harry Bradbeer',
    ]);
  });

  test('merges one person credited across departments into a single entry', () => {
    const crew = normalizeCrew(
      {
        directing: [director],
        writing: [{ jobs: ['Writer', 'Director'], person: person(1, 'Harry Bradbeer') }],
      },
      'MOVIE',
    );

    expect(crew).toHaveLength(1);
    expect(crew[0].job).toBe('Director, Writer');
  });

  test('supports legacy singular `job`', () => {
    const crew = normalizeCrew(
      {
        camera: [{ job: 'Director of Photography', person: person(9, 'Giles Nuttgens') }],
      },
      'MOVIE',
    );

    expect(crew[0].job).toBe('Director of Photography');
  });
});

describe('normalizeSearchResult', () => {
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

  test('a movie row normalizes as MOVIE with the supplied instant', () => {
    const normalized = normalizeSearchResult({ type: 'movie', movie }, NOW);

    expect(normalized).toMatchObject({
      id: 'trakt-100',
      title: 'Perfect Blue',
      type: 'MOVIE',
      year: 1997,
      coverImage: 'https://walter.trakt.tv/movies/100/poster.jpg',
      lastUpdated: NOW,
      externalIds: { trakt: 100, tmdb: 10494 },
    });
  });

  test('a show row normalizes as TV and carries aired episodes', () => {
    const normalized = normalizeSearchResult({ type: 'show', show }, NOW);

    expect(normalized).toMatchObject({
      id: 'trakt-200',
      type: 'TV',
      totalEpisodes: 15,
      externalIds: { trakt: 200, tmdb: 46004 },
    });
  });

  test('a row whose declared type is missing its payload drops out', () => {
    expect(normalizeSearchResult({ type: 'movie' }, NOW)).toBeNull();
    expect(normalizeSearchResult({ type: 'show', movie }, NOW)).toBeNull();
  });
});

describe('normalizeWatchedMovie', () => {
  const watched: TraktWatchedMovie = {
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

  test('plays becomes currentProgress and last_watched_at becomes lastUpdated', () => {
    expect(normalizeWatchedMovie(watched)).toMatchObject({
      id: 'trakt-100',
      title: 'Perfect Blue',
      type: 'MOVIE',
      currentProgress: 3,
      lastUpdated: '2026-07-01T21:30:00.000Z',
      externalIds: { trakt: 100, tmdb: 10494 },
    });
  });
});

describe('normalizeMovie release date', () => {
  const NOW = '2026-07-10T12:00:00.000Z';
  const base: TraktMovie = { title: 'Dune', ids: { trakt: 7 } };

  test('carries `released` through as releaseDate', () => {
    expect(normalizeMovie({ ...base, released: '2026-12-18' }, NOW).releaseDate).toBe('2026-12-18');
  });

  test('treats an empty string as no release date, not a blocked log', () => {
    expect(normalizeMovie({ ...base, released: '' }, NOW).releaseDate).toBeUndefined();
  });
});

describe('orderSeasons', () => {
  test('numbers seasons ascending but moves specials (0) to the end', () => {
    const ordered = orderSeasons([
      { number: 0 },
      { number: 2 },
      { number: 1 },
      { number: 0, extra: 1 },
    ]);
    expect(ordered.map((s) => s.number)).toEqual([1, 2, 0, 0]);
  });
});

describe('normalizeSeason', () => {
  const season: TraktShowSeason = {
    number: 1,
    ids: { trakt: 9 },
    // Payload order is reversed so the ascending sort is observable.
    episodes: [
      { season: 1, number: 2, title: 'Two', runtime: 45 },
      { season: 1, number: 1, title: '', runtime: 50, first_aired: '2022-01-01T00:00:00.000Z' },
    ],
  };

  test('labels as "Season N", sorts episodes, keeps runtime and airdate, drops empty optionals', () => {
    const normalized = normalizeSeason(season);
    expect(normalized.title).toBe('Season 1');
    expect(normalized.episodes[0]).toEqual({
      number: 1,
      title: 'Episode 1',
      firstAired: '2022-01-01T00:00:00.000Z',
      runtime: 50,
    });
    expect(normalized.episodes[1]).toEqual({
      number: 2,
      title: 'Two',
      runtime: 45,
    });
  });

  test('season 0 is labelled "Specials"', () => {
    expect(normalizeSeason({ number: 0, ids: { trakt: 1 }, episodes: [] }).title).toBe('Specials');
  });
});

/**
 * `/shows/:id/progress/watched` response, copied verbatim from Trakt's API
 * blueprint (fixture from the real payload shape, never from our own
 * interfaces — docs/solutions/trakt-progress-episodes-have-no-season-field.md).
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
  test('collects "S-E" keys for completed episodes, tolerating 0/1 and true/false', () => {
    // Real payload shape: progress episodes carry no `season` field — the
    // season number lives only on the enclosing season object.
    const progress: TraktShowProgress = {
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
    };
    const result = normalizeWatchedProgress(progress);
    expect(result.watchedKeys).toEqual(new Set(['1-1', '1-2', '2-2']));
    // The instant rides along only for completed episodes with one.
    expect(result.lastWatchedAt).toEqual({ '1-1': '2026-09-01T20:00:00.000Z' });
    // Every listed (= aired) episode, in Trakt's order, watched or not — the
    // catch-up chain subtracts `watchedKeys` from this (plan 0037).
    expect(result.airedEpisodes).toEqual([
      { season: 1, number: 1 },
      { season: 1, number: 2 },
      { season: 1, number: 3 },
      { season: 2, number: 1 },
      { season: 2, number: 2 },
    ]);
  });

  /**
   * Plan 0035 KTD4. `aired` used to be read off the payload and dropped, which
   * left the two `next_episode: null` cases — "nothing has aired" and "you
   * finished it" — indistinguishable downstream.
   */
  test('carries Trakt’s aired count through, including 0', () => {
    expect(normalizeWatchedProgress({ ...PROGRESS_PAYLOAD, aired: 12 }).aired).toBe(12);
    expect(normalizeWatchedProgress({ ...PROGRESS_PAYLOAD, aired: 0 }).aired).toBe(0);
  });

  test('an absent aired count stays absent — never coerced to 0', () => {
    // A persisted pre-0035 payload has no `aired`; reporting it as 0 would
    // claim an unaired show for something the user finished long ago.
    const { aired: _dropped, ...noAired } = PROGRESS_PAYLOAD;
    expect(normalizeWatchedProgress(noAired).aired).toBeUndefined();
  });
});

describe('normalizeWatchedProgress next_episode (plan 0019 U1)', () => {
  test('carries season/number/title and the extended=full air instant', () => {
    const { nextEpisode } = normalizeWatchedProgress({
      ...PROGRESS_PAYLOAD,
      next_episode: {
        // Trakt's documented next_episode fields plus what extended=full adds
        // to any episode object (first_aired, runtime).
        season: 1,
        number: 7,
        title: 'Water',
        first_aired: '2015-04-19T01:00:00.000Z',
        runtime: 58,
      },
    });
    expect(nextEpisode).toEqual({
      season: 1,
      number: 7,
      title: 'Water',
      firstAired: '2015-04-19T01:00:00.000Z',
      runtime: 58,
    });
  });

  test('next_episode: null (caught up) leaves nextEpisode undefined', () => {
    const result = normalizeWatchedProgress({
      ...PROGRESS_PAYLOAD,
      next_episode: null,
    });
    expect(result.nextEpisode).toBeUndefined();
    expect(result.watchedKeys.has('1-6')).toBe(true);
  });

  test('first_aired: null is carried as null, not dropped', () => {
    // An unknown air date must stay distinguishable from "aired" — the Up Next
    // split excludes it knowingly instead of guessing.
    const { nextEpisode } = normalizeWatchedProgress({
      next_episode: { season: 2, number: 1, title: 'TBA', first_aired: null },
    });
    expect(nextEpisode).toEqual({
      season: 2,
      number: 1,
      title: 'TBA',
      firstAired: null,
    });
  });
});

describe('normalizeWatchedShow', () => {
  test('counts watched episodes excluding specials (season 0)', () => {
    const watched: TraktWatchedShow = {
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

    const item = normalizeWatchedShow(watched);
    expect(item.currentProgress).toBe(2);
    expect(item.totalEpisodes).toBe(12);
  });
});

describe('normalizeHistoryItem', () => {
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

  test('a movie row → entry keyed by the log id, item typed MOVIE', () => {
    const raw: TraktHistoryItem = {
      id: 987654321,
      watched_at: '2026-07-20T18:30:00.000Z',
      action: 'watch',
      type: 'movie',
      movie,
    };

    const entry = normalizeHistoryItem(raw);
    expect(entry).toMatchObject({
      id: 'trakt-987654321',
      provider: 'trakt',
      watchedAt: '2026-07-20T18:30:00.000Z',
    });
    expect(entry?.item.type).toBe('MOVIE');
    expect(entry?.item.id).toBe('trakt-100');
    expect(entry?.episodes).toBeUndefined();
    expect(entry?.season).toBeUndefined();
  });

  test('an episode row → entry whose item is the show, with season+episode', () => {
    const raw: TraktHistoryItem = {
      id: 42,
      watched_at: '2026-07-20T23:30:00.000Z',
      action: 'watch',
      type: 'episode',
      show,
      episode: { season: 2, number: 5, title: 'Nadeko Snake' },
    };

    const entry = normalizeHistoryItem(raw);
    expect(entry).toMatchObject({
      id: 'trakt-42',
      provider: 'trakt',
      season: 2,
      episodes: [5],
    });
    expect(entry?.item.type).toBe('TV');
    expect(entry?.item.id).toBe('trakt-200');
  });

  test('a row of an unmodeled type drops out as null', () => {
    const raw = {
      id: 1,
      watched_at: '2026-07-20T18:30:00.000Z',
      type: 'person',
    } as unknown as TraktHistoryItem;
    expect(normalizeHistoryItem(raw)).toBeNull();
  });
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
  test('normalizes the show as the item and the episode alongside it', () => {
    const entry = normalizeCalendarShowRow(
      {
        first_aired: '2026-07-29T01:00:00.000Z',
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
      firstAired: '2026-07-29T01:00:00.000Z',
      runtime: 24,
    });
  });

  test('the row-level air instant wins over the episode copy', () => {
    // Both carry one under extended=full; the row is what Trakt bucketed the
    // day by, so a disagreement must not move the entry to another day.
    const entry = normalizeCalendarShowRow(
      {
        first_aired: '2026-07-29T01:00:00.000Z',
        episode: {
          season: 1,
          number: 1,
          first_aired: '2026-07-30T01:00:00.000Z',
        },
        show: CALENDAR_SHOW,
      },
      NOW_ISO,
    );
    expect(entry?.episode.firstAired).toBe('2026-07-29T01:00:00.000Z');
  });

  test('falls back to the episode air instant when the row omits one', () => {
    const entry = normalizeCalendarShowRow(
      {
        episode: { season: 1, number: 1, first_aired: '2026-07-30T01:00:00.000Z' },
        show: CALENDAR_SHOW,
      },
      NOW_ISO,
    );
    expect(entry?.episode.firstAired).toBe('2026-07-30T01:00:00.000Z');
  });

  test('omits an empty title and a missing runtime rather than emitting blanks', () => {
    const entry = normalizeCalendarShowRow(
      {
        first_aired: '2026-07-29T01:00:00.000Z',
        episode: { season: 1, number: 1, title: '', runtime: null },
        show: CALENDAR_SHOW,
      },
      NOW_ISO,
    );
    expect(entry?.episode).toEqual({
      season: 1,
      number: 1,
      firstAired: '2026-07-29T01:00:00.000Z',
    });
  });

  test('a malformed row drops instead of throwing', () => {
    const airing = '2026-07-29T01:00:00.000Z';
    const episode = { season: 1, number: 1 };

    expect(normalizeCalendarShowRow({ first_aired: airing, episode }, NOW_ISO)).toBeNull();
    // A show Trakt can't identify — the item id would be `trakt-undefined`.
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
  });
});

describe('normalizeCalendarMovieRow', () => {
  test('fills the ReleaseCalendar slot its calendar answers for', () => {
    const theatrical = normalizeCalendarMovieRow(
      { released: '2026-07-31', movie: CALENDAR_MOVIE },
      'theatrical',
      NOW_ISO,
    );
    expect(theatrical).toMatchObject({ kind: 'theatrical', date: '2026-07-31' });
    expect(theatrical?.item.id).toBe('trakt-400');
    expect(theatrical?.item.type).toBe('MOVIE');
    // Exactly one slot — an absent sibling means "Trakt didn't answer for it",
    // not "no such release" (the TMDB catalogue may fill it later).
    expect(theatrical?.item.releaseCalendar).toEqual({ theatrical: '2026-07-31' });
  });

  test('a malformed row drops instead of throwing', () => {
    expect(normalizeCalendarMovieRow({ movie: CALENDAR_MOVIE }, 'theatrical', NOW_ISO)).toBeNull();
    expect(
      normalizeCalendarMovieRow({ released: null, movie: CALENDAR_MOVIE }, 'theatrical', NOW_ISO),
    ).toBeNull();
    // An instant is never truncated to a day — that would name the UTC day,
    // which is the wrong local day west of Greenwich.
    expect(
      normalizeCalendarMovieRow(
        { released: '2026-07-31T00:00:00.000Z', movie: CALENDAR_MOVIE },
        'theatrical',
        NOW_ISO,
      ),
    ).toBeNull();
    expect(normalizeCalendarMovieRow({ released: '2026-07-31' }, 'theatrical', NOW_ISO)).toBeNull();
    expect(
      normalizeCalendarMovieRow(
        { released: '2026-07-31', movie: { title: 'Untitled', ids: {} } },
        'theatrical',
        NOW_ISO,
      ),
    ).toBeNull();
  });
});

describe('normalized items carry no undefined keys', () => {
  const NOW = '2026-07-10T12:00:00.000Z';

  test('a full movie payload maps every field', () => {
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
  });

  test('a bare movie payload leaves optional fields absent', () => {
    expect(
      normalizeMovie({ title: 'Dune', ids: { trakt: 7 }, images: { fanart: [] } }, NOW),
    ).toStrictEqual({
      id: 'trakt-7',
      title: 'Dune',
      coverImage: '',
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: NOW,
      externalIds: { trakt: 7 },
    });
  });

  test('a bare show leaves totalEpisodes absent', () => {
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
  });

  test('a watched show without seasons has no progress and keeps its own instant', () => {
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
});

describe('normalizeMediaImages', () => {
  test('prefixes scheme-less paths and keeps full URLs as they are', () => {
    expect(
      normalizeMediaImages({
        images: { poster: ['https://cdn/p.jpg', 'second.jpg'], fanart: ['walter.trakt.tv/f.jpg'] },
      }),
    ).toStrictEqual({
      coverImage: 'https://cdn/p.jpg',
      backdropImage: 'https://walter.trakt.tv/f.jpg',
    });
  });

  test('no images or an empty fanart list leaves the backdrop absent', () => {
    expect(normalizeMediaImages({})).toStrictEqual({ coverImage: '' });
    expect(normalizeMediaImages({ images: { fanart: [] } })).toStrictEqual({ coverImage: '' });
  });
});

describe('normalizeWatchlistRow', () => {
  const NOW = '2026-07-10T12:00:00.000Z';
  const movie: TraktMovie = { title: 'Dune', ids: { trakt: 7 } };
  const show: TraktShow = { title: 'Mushishi', ids: { trakt: 9 } };

  test('stamps the row with its listed_at, falling back to now', () => {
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
  });

  test('a row whose type does not match its payload drops out', () => {
    expect(normalizeWatchlistRow({ type: 'movie', show }, NOW)).toBeNull();
    expect(normalizeWatchlistRow({ type: 'show', movie }, NOW)).toBeNull();
    expect(normalizeWatchlistRow({ type: 'season', movie, show }, NOW)).toBeNull();
  });
});

describe('normalizeSearchResult unmodeled rows', () => {
  test('an episode row drops even when it embeds a show', () => {
    expect(
      normalizeSearchResult(
        { type: 'episode', show: { title: 'Mushishi', ids: { trakt: 9 } } },
        '2026-07-10T12:00:00.000Z',
      ),
    ).toBeNull();
  });
});

describe('normalizeCastEntry ids', () => {
  test('carries the TMDB id and defaults a missing character to empty', () => {
    expect(
      normalizeCastEntry({ person: { name: 'Ginko', ids: { slug: 'ginko', tmdb: 5 } } }),
    ).toStrictEqual({
      id: 'trakt-person-ginko',
      name: 'Ginko',
      character: '',
      headshot: '',
      tmdbId: 5,
    });
  });

  test('leaves tmdbId absent when Trakt has none', () => {
    expect(normalizeCastEntry({ character: 'Ginko', person: person(1, 'Joe') })).toStrictEqual({
      id: 'trakt-person-1',
      name: 'Joe',
      character: 'Ginko',
      headshot: '',
    });
  });
});

describe('normalizeCrew department order', () => {
  const credit = (id: number, job: string) => [{ jobs: [job], person: person(id, `P${id}`) }];

  test('a movie bills unranked jobs in department order, unknown departments last', () => {
    const crew = normalizeCrew(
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
    expect(crew.map((member) => member.id)).toEqual(
      Array.from({ length: 10 }, (_, index) => `trakt-person-${index + 1}`),
    );
  });

  test('a series bills directors ahead of production', () => {
    const crew = normalizeCrew(
      { production: credit(2, 'Producer'), directing: credit(1, 'Director') },
      'TV',
    );
    expect(crew.map((member) => member.id)).toEqual(['trakt-person-1', 'trakt-person-2']);
  });

  test('no crew, an empty department, and job-less credits', () => {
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

describe('normalizeStudio', () => {
  test('ids the studio by trakt id, else slug, and carries the TMDB id', () => {
    expect(
      normalizeStudio({ name: 'A24', ids: { trakt: 5, slug: 'a24', tmdb: 41077 } }),
    ).toStrictEqual({ id: 'trakt-studio-5', name: 'A24', tmdbId: 41077 });
    expect(normalizeStudio({ name: 'A24', ids: { slug: 'a24' } })).toStrictEqual({
      id: 'trakt-studio-a24',
      name: 'A24',
    });
  });
});

describe('normalizeSeason optional episode fields', () => {
  test('drops empty or missing overview, air date and runtime', () => {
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
  });

  test('a season without episodes has none', () => {
    expect(normalizeSeason({ number: 1, ids: {} }).episodes).toEqual([]);
  });
});

describe('normalizeWatchedProgress sparse payloads', () => {
  test('only a real last_watched_at is recorded, and no aired count stays absent', () => {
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

  test('a next episode drops a blank title and runtime and nulls a blank air date', () => {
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

describe('normalizeHistoryItem payload checks', () => {
  const movie: TraktMovie = { title: 'Dune', ids: { trakt: 7 } };
  const show: TraktShow = { title: 'Mushishi', ids: { trakt: 9 } };
  const episode = { season: 1, number: 2 };
  const row = (extra: Partial<TraktHistoryItem>): TraktHistoryItem => ({
    id: 1,
    watched_at: '2026-07-20T18:30:00.000Z',
    type: 'movie',
    ...extra,
  });

  test('drops rows missing the payload their type needs', () => {
    expect(normalizeHistoryItem(row({ type: 'movie', show, episode }))).toBeNull();
    expect(normalizeHistoryItem(row({ type: 'show', movie, show, episode }))).toBeNull();
    expect(normalizeHistoryItem(row({ type: 'episode', movie, episode }))).toBeNull();
    expect(normalizeHistoryItem(row({ type: 'episode', show }))).toBeNull();
  });

  test('a movie row ignores a stray episode payload', () => {
    expect(normalizeHistoryItem(row({ type: 'episode', movie, show, episode }))?.item.id).toBe(
      'trakt-9',
    );
  });
});

describe('normalizeCalendarShowRow guards', () => {
  const airing = '2026-07-29T01:00:00.000Z';
  const episode = { season: 1, number: 1 };

  test('drops shows without a usable title or ids, and specials', () => {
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

  test('a null episode title stays absent', () => {
    expect(
      normalizeCalendarShowRow(
        { first_aired: airing, episode: { ...episode, title: null }, show: CALENDAR_SHOW },
        NOW_ISO,
      )?.episode,
    ).toStrictEqual({ season: 1, number: 1, firstAired: airing });
  });
});

describe('normalizeCalendarMovieRow guards', () => {
  test('drops movies without a usable title or ids', () => {
    for (const movie of [
      { ids: { trakt: 1 } },
      { title: '', ids: { trakt: 1 } },
      { title: 'No ids' },
    ] as TraktMovie[]) {
      expect(
        normalizeCalendarMovieRow({ released: '2026-07-31', movie }, 'theatrical', NOW_ISO),
      ).toBeNull();
    }
  });
});
