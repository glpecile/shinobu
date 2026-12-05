import { describe, expect, test } from 'bun:test';

import {
  earliestReleaseDates,
  namesMatch,
  normalizeCreditEpisodes,
  normalizeCreditRows,
  normalizePersonDetails,
  normalizePersonSearch,
  parseTmdbItemId,
  pickPersonMatch,
  type TmdbCastCredit,
  type TmdbCrewCredit,
  type TmdbPersonResponse,
} from './normalize';

const NOW = '2026-07-19T12:00:00.000Z';

function movie(
  id: number,
  title: string,
  releaseDate: string | null,
  extra: Partial<TmdbCastCredit & TmdbCrewCredit> = {},
) {
  return {
    id,
    media_type: 'movie',
    title,
    release_date: releaseDate,
    poster_path: `/poster-${id}.jpg`,
    ...extra,
  };
}

function show(
  id: number,
  name: string,
  firstAirDate: string | null,
  extra: Partial<TmdbCastCredit & TmdbCrewCredit> = {},
) {
  return {
    id,
    media_type: 'tv',
    name,
    first_air_date: firstAirDate,
    ...extra,
  };
}

function personResponse(overrides: Partial<TmdbPersonResponse> = {}): TmdbPersonResponse {
  return { id: 500, name: 'Tom Cruise', ...overrides };
}

describe('normalizePersonDetails', () => {
  test('maps bio fields and image sizes, omitting empties', () => {
    const { person } = normalizePersonDetails(
      personResponse({
        biography: 'An actor.',
        birthday: '1962-07-03',
        deathday: '',
        place_of_birth: 'Syracuse, New York, USA',
        known_for_department: 'Acting',
        profile_path: '/tom.jpg',
      }),
      NOW,
    );

    expect(person).toEqual({
      tmdbId: 500,
      name: 'Tom Cruise',
      headshot: 'https://image.tmdb.org/t/p/w342/tom.jpg',
      headshotFull: 'https://image.tmdb.org/t/p/original/tom.jpg',
      biography: 'An actor.',
      birthday: '1962-07-03',
      birthplace: 'Syracuse, New York, USA',
      knownForDepartment: 'Acting',
    });
  });

  test('collapses the blank lines between biography paragraphs', () => {
    const { person } = normalizePersonDetails(
      personResponse({ biography: 'One.\n\nTwo.\n \nThree.' }),
      NOW,
    );
    expect(person.biography).toBe('One.\nTwo.\nThree.');
  });

  test('renders empty strings for a person without a headshot', () => {
    const { person } = normalizePersonDetails(personResponse(), NOW);
    expect(person.headshot).toBe('');
    expect(person.headshotFull).toBe('');
    expect(person.biography).toBeUndefined();
  });
});

describe('tvCredits', () => {
  test('keys each show credit by its item id, with no count on a Creator credit', () => {
    const { tvCredits } = normalizePersonDetails(
      personResponse({
        combined_credits: {
          cast: [movie(1, 'Top Gun', '1986-05-16', { credit_id: 'm1' })],
          crew: [
            show(1396, 'Breaking Bad', '2008-01-20', {
              job: 'Director',
              department: 'Directing',
              credit_id: 'd1',
              episode_count: 5,
            }),
            show(1396, 'Breaking Bad', '2008-01-20', {
              job: 'Creator',
              department: 'Creator',
              credit_id: 'c1',
              episode_count: null,
            }),
          ],
        },
      }),
      NOW,
    );
    expect(tvCredits).toEqual({
      'tmdb-tv-1396': [
        { creditId: 'd1', kind: 'crew', role: 'Director', episodeCount: 5 },
        { creditId: 'c1', kind: 'crew', role: 'Creator', episodeCount: null },
      ],
    });
  });
});

describe('normalizeCreditEpisodes', () => {
  test('sorts episodes into air order and drops unnumbered ones', () => {
    expect(
      normalizeCreditEpisodes({
        media: {
          episodes: [
            { season_number: 5, episode_number: 16, name: 'Felina' },
            { season_number: null, episode_number: 2, name: 'Lost' },
            { season_number: 1, episode_number: 1, name: 'Pilot' },
          ],
        },
      }),
    ).toEqual([
      { season: 1, number: 1, title: 'Pilot' },
      { season: 5, number: 16, title: 'Felina' },
    ]);
  });
});

describe('normalizeCreditRows', () => {
  test('cast becomes an Acting row; crew groups by department', () => {
    const rows = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [movie(1, 'Top Gun', '1986-05-16')],
          crew: [movie(2, 'Mission', '1996-05-22', { department: 'Production', job: 'Producer' })],
        },
      }),
      NOW,
    );

    expect(rows.map((row) => row.role)).toEqual(['Acting', 'Production']);
    expect(rows[0].items[0]).toEqual({
      id: 'tmdb-movie-1',
      title: 'Top Gun',
      coverImage: 'https://image.tmdb.org/t/p/w342/poster-1.jpg',
      backdropImage: '',
      year: 1986,
      releaseDate: '1986-05-16',
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: NOW,
      externalIds: { tmdb: 1 },
    });
  });

  test('sorts a row newest-first with undated (upcoming) work leading', () => {
    const [row] = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [
            movie(1, 'Old', '1999-01-01'),
            movie(2, 'Unscheduled', null),
            movie(3, 'New', '2026-01-01'),
          ],
        },
      }),
      NOW,
    );

    expect(row.items.map((item) => item.title)).toEqual(['Unscheduled', 'New', 'Old']);
  });

  test('dedupes a show credited once per character within a row', () => {
    const [row] = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [
            show(9, 'Rick and Morty', '2013-12-02', { character: 'Rick' }),
            show(9, 'Rick and Morty', '2013-12-02', { character: 'Morty' }),
          ],
        },
      }),
      NOW,
    );

    expect(row.items).toHaveLength(1);
    expect(row.items[0].id).toBe('tmdb-tv-9');
    expect(row.items[0].type).toBe('TV');
    // Both characters still read, after the year (plan 0035 R14) — the merge
    // is what the row is for, and the year never displaces it.
    expect(row.details['tmdb-tv-9']).toBe('2013 · Rick, Morty');
  });

  /**
   * Plan 0035 R14/R16. The year is a prefix on the subtitle that already
   * existed, joined with the same `·` the meta line uses. An undated credit
   * contributes no year and no stray separator, and keeps its sorts-first
   * position among the unreleased work.
   */
  describe('release years in the subtitle', () => {
    test('an undated credit shows the role alone — no year, no separator', () => {
      const [row] = normalizeCreditRows(
        personResponse({
          combined_credits: {
            cast: [movie(2, 'Unscheduled', null, { character: 'Someone' })],
          },
        }),
        NOW,
      );
      expect(row.details['tmdb-movie-2']).toBe('Someone');
      // Still first in the row: R16 leaves the sort exactly where it was.
      expect(row.items[0].id).toBe('tmdb-movie-2');
    });

    test('a credit with neither year nor role has no subtitle key', () => {
      const [row] = normalizeCreditRows(
        personResponse({
          combined_credits: {
            crew: [movie(4, 'Untold', null, { department: 'Directing' })],
          },
        }),
        NOW,
      );
      expect(row.details).toEqual({});
    });
  });

  // `roles` is the same credit without the year: it feeds the card-actions
  // sheet, whose header already reads "MOVIE · 2026".
  test('carries character/job details and bare roles keyed by item id', () => {
    const rows = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [movie(1, 'Top Gun', '1986-05-16', { character: 'Maverick' })],
          crew: [
            movie(2, 'Mission', '1996-05-22', { department: 'Directing', job: 'Director' }),
            movie(3, 'Untold', '2001-01-01', { department: 'Directing' }),
          ],
        },
      }),
      NOW,
    );

    const acting = rows.find((row) => row.role === 'Acting');
    const directing = rows.find((row) => row.role === 'Directing');
    expect(acting?.details).toEqual({ 'tmdb-movie-1': '1986 · Maverick' });
    // A credit without a job carries only its year (plan 0035 R14) — before
    // the years landed it had no subtitle at all.
    expect(directing?.details).toEqual({
      'tmdb-movie-2': '1996 · Director',
      'tmdb-movie-3': '2001',
    });
    // Year but no job: a subtitle, never a role.
    expect(acting?.roles).toEqual({ 'tmdb-movie-1': 'Maverick' });
    expect(directing?.roles).toEqual({ 'tmdb-movie-2': 'Director' });
  });

  test('drops unknown media types, untitled credits, and department-less crew', () => {
    const rows = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [
            { id: 1, media_type: 'episode', title: 'Some Episode' },
            { id: 2, media_type: 'movie', title: '' },
          ],
          crew: [movie(3, 'Film', '2000-01-01', { job: 'Grip' })],
        },
      }),
      NOW,
    );

    expect(rows).toEqual([]);
  });

  test('the known-for department row leads even when smaller', () => {
    const rows = normalizeCreditRows(
      personResponse({
        known_for_department: 'Directing',
        combined_credits: {
          cast: [movie(1, 'Cameo A', '2001-01-01'), movie(2, 'Cameo B', '2002-01-01')],
          crew: [movie(3, 'The Film', '2003-01-01', { department: 'Directing', job: 'Director' })],
        },
      }),
      NOW,
    );

    expect(rows.map((row) => row.role)).toEqual(['Directing', 'Acting']);
  });

  test('treats a 0 vote_average as unrated', () => {
    const [row] = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [
            movie(1, 'Rated', '2001-01-01', { vote_average: 7.4 }),
            movie(2, 'Unrated', '2000-01-01', { vote_average: 0 }),
          ],
        },
      }),
      NOW,
    );

    expect(row.items[0].ratings).toEqual([{ source: 'tmdb', value: 7.4, scale: 10 }]);
    expect(row.items[1].ratings).toBeUndefined();
  });
});

describe('pickPersonMatch', () => {
  const candidates = [
    { tmdbId: 1, name: 'Tom Hardy' },
    { tmdbId: 2, name: 'Tom Cruise' },
    { tmdbId: 3, name: 'Cruise Tom' },
  ];

  test('prefers the exact (case/diacritic-insensitive) name match', () => {
    expect(pickPersonMatch(candidates, 'tom cruise')?.tmdbId).toBe(2);
    expect(pickPersonMatch([{ tmdbId: 4, name: 'José García' }], 'Jose Garcia')?.tmdbId).toBe(4);
  });

  test('falls back to a word-order swap before relevance order', () => {
    // AniList romanizes family-name-first; TMDB is given-name-first.
    expect(
      pickPersonMatch(
        [
          { tmdbId: 1, name: 'Yuki Kobayashi' },
          { tmdbId: 2, name: 'Yuki Kaji' },
        ],
        'Kaji Yuki',
      )?.tmdbId,
    ).toBe(2);
  });

  test('falls back to the top hit, and null on no results', () => {
    expect(pickPersonMatch(candidates, 'Thomas Cruise Mapother')?.tmdbId).toBe(1);
    expect(pickPersonMatch([], 'Anyone')).toBeNull();
  });
});

// The veto `state/queries/anilist.ts` puts on `pickPersonMatch`'s top-hit
// fallback before deep-linking an AniList staff page (plan 0035 R13).
describe('namesMatch', () => {
  test('accepts a word-order swap and folded diacritics, rejects a near-name', () => {
    expect(namesMatch('Kaji Yuki', 'Yuki Kaji')).toBe(true);
    expect(namesMatch('Jose Gonzalez', 'José González')).toBe(true);
    expect(namesMatch('Timothy Chalamet-Adjacent', 'Timothée Chalamet')).toBe(false);
  });
});

describe('normalizePersonSearch', () => {
  test('drops nameless results and keeps ids', () => {
    expect(
      normalizePersonSearch({
        results: [{ id: 1, name: 'A' }, { id: 2, name: '' }, { id: 3 }],
      }),
    ).toEqual([{ tmdbId: 1, name: 'A', image: '' }]);
  });
});

import {
  normalizeCompanySearch,
  normalizeMovieCatalogue,
  normalizeMultiSearch,
  normalizeStudioDetails,
  normalizeTitleSearch,
  normalizeTvCatalogue,
  normalizeTvEpisode,
} from './normalize';

describe('normalizeMovieCatalogue', () => {
  test('maps catalogue fields, credits, and studios from one payload', () => {
    const result = normalizeMovieCatalogue(
      {
        id: 603,
        title: 'The Matrix',
        original_title: 'The Matrix',
        overview: 'A hacker learns the truth.',
        poster_path: '/matrix.jpg',
        backdrop_path: '/matrix-wide.jpg',
        release_date: '1999-03-30',
        runtime: 136,
        vote_average: 8.2,
        genres: [
          { id: 1, name: 'Action' },
          { id: 2, name: '' },
        ],
        production_companies: [
          { id: 79, name: 'Village Roadshow Pictures', logo_path: '/vr.png' },
          { id: 80, name: '' },
        ],
        credits: {
          cast: [
            {
              id: 6384,
              name: 'Keanu Reeves',
              character: 'Neo',
              order: 0,
              profile_path: '/keanu.jpg',
            },
          ],
          crew: [
            { id: 2, name: 'Producer', department: 'Production', job: 'Producer' },
            { id: 3, name: 'Assistant', department: 'Directing', job: 'First Assistant Director' },
            { id: 4, name: 'Story', department: 'Writing', job: 'Story' },
            { id: 5, name: 'Screenwriter', department: 'Writing', job: 'Screenplay' },
            { id: 6, name: 'Makeup', department: 'Costume & Make-Up', job: 'Makeup Artist' },
            { id: 7, name: 'Costume', department: 'Costume & Make-Up', job: 'Costume Design' },
            { id: 8, name: 'Stunts', department: 'Crew', job: 'Stunt Coordinator' },
            { id: 9, name: 'Music', department: 'Sound', job: 'Original Music Composer' },
            { id: 10, name: 'Editor', department: 'Editing', job: 'Editor' },
            { id: 11, name: 'DP', department: 'Camera', job: 'Director of Photography' },
            { id: 9339, name: 'Lana Wachowski', department: 'Directing', job: 'Director' },
            { id: 9339, name: 'Lana Wachowski', department: 'Writing', job: 'Writer' },
            { id: 1, name: 'Grip Person', department: 'Crew', job: 'Grip' },
          ],
        },
      },
      NOW,
    );

    expect(result?.catalogue).toEqual({
      id: 'tmdb-movie-603',
      title: 'The Matrix',
      // An original title equal to the title is no alternate — omitted.
      titles: { english: 'The Matrix' },
      coverImage: 'https://image.tmdb.org/t/p/w342/matrix.jpg',
      backdropImage: 'https://image.tmdb.org/t/p/w1280/matrix-wide.jpg',
      overview: 'A hacker learns the truth.',
      year: 1999,
      releaseDate: '1999-03-30',
      runtime: 136,
      ratings: [{ source: 'tmdb', value: 8.2, scale: 10 }],
      genres: ['Action'],
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: NOW,
      externalIds: { tmdb: 603 },
    });
    expect(result?.cast).toEqual([
      {
        id: 'tmdb-person-6384',
        name: 'Keanu Reeves',
        character: 'Neo',
        headshot: 'https://image.tmdb.org/t/p/w185/keanu.jpg',
        tmdbId: 6384,
      },
    ]);
    // One entry per person, jobs merged across departments, billing order.
    expect(result?.crew.map((member) => [member.name, member.job])).toEqual([
      ['Lana Wachowski', 'Director, Writer'],
      ['Screenwriter', 'Screenplay'],
      ['Story', 'Story'],
      ['DP', 'Director of Photography'],
      ['Editor', 'Editor'],
      ['Music', 'Original Music Composer'],
      ['Stunts', 'Stunt Coordinator'],
      ['Costume', 'Costume Design'],
      ['Makeup', 'Makeup Artist'],
      ['Producer', 'Producer'],
      ['Assistant', 'First Assistant Director'],
      ['Grip Person', 'Grip'],
    ]);
    expect(result?.studios).toEqual([
      {
        id: 'tmdb-studio-79',
        name: 'Village Roadshow Pictures',
        tmdbId: 79,
        logo: 'https://image.tmdb.org/t/p/w185/vr.png',
      },
    ]);
  });

  test('returns null for an untitled record', () => {
    expect(normalizeMovieCatalogue({ id: 1 }, NOW)).toBeNull();
  });
});

describe('normalizeTvCatalogue', () => {
  test('reads aggregate credits, episode runtime, and totals', () => {
    const result = normalizeTvCatalogue(
      {
        id: 94605,
        name: 'Arcane',
        first_air_date: '2021-11-06',
        episode_run_time: [41],
        number_of_episodes: 18,
        created_by: [{ id: 7, name: 'Christian Linke' }],
        aggregate_credits: {
          cast: [
            {
              id: 22227,
              name: 'Hailee Steinfeld',
              order: 0,
              roles: [{ character: 'Vi (voice)' }, { character: 'Young Vi (voice)' }],
            },
          ],
          crew: [
            {
              id: 5,
              name: 'Producer',
              department: 'Production',
              jobs: [{ job: 'Executive Producer' }],
            },
            { id: 6, name: 'Director', department: 'Directing', jobs: [{ job: 'Director' }] },
            { id: 8, name: 'Writer', department: 'Writing', jobs: [{ job: 'Writer' }] },
            { id: 7, name: 'Christian Linke', department: 'Writing', jobs: [{ job: 'Writer' }] },
          ],
        },
      },
      NOW,
    );

    expect(result?.catalogue.type).toBe('TV');
    expect(result?.catalogue.runtime).toBe(41);
    expect(result?.catalogue.totalEpisodes).toBe(18);
    expect(result?.cast[0].character).toBe('Vi (voice), Young Vi (voice)');
    expect(result?.cast[0].tmdbId).toBe(22227);
    // Creators stand in for the showrunner, then writers, then directors.
    expect(result?.crew.map((member) => [member.name, member.job])).toEqual([
      ['Christian Linke', 'Creator, Writer'],
      ['Writer', 'Writer'],
      ['Director', 'Director'],
      ['Producer', 'Executive Producer'],
    ]);
  });
});

describe('normalizeTvEpisode', () => {
  test('merges a person TMDB credits twice into one card', () => {
    const result = normalizeTvEpisode(
      {
        episode_number: 7,
        name: 'Yes & Baby',
        credits: {
          cast: [
            { id: 3593833, name: 'Jude Mack', character: 'Katie Quinn', order: 7 },
            { id: 3593833, name: 'Jude Mack', character: "Katie 'Boots' Quinn", order: 12 },
          ],
          guest_stars: [
            { id: 3593833, name: 'Jude Mack', character: 'Katie Quinn', order: 0 },
            { id: 77, name: 'Guest Star', character: 'Themself', order: 1 },
          ],
        },
      },
      7,
    );

    expect(result.cast.map((member) => [member.id, member.character])).toEqual([
      ['tmdb-person-3593833', "Katie Quinn, Katie 'Boots' Quinn"],
      ['tmdb-person-77', 'Themself'],
    ]);
  });
});

describe('normalizeStudioDetails', () => {
  test('builds company header and per-medium rows, dropping empty ones', () => {
    const result = normalizeStudioDetails(
      {
        company: {
          id: 21444,
          name: 'MAPPA',
          logo_path: '/mappa.png',
          headquarters: 'Suginami, Tokyo',
          homepage: 'https://mappa.co.jp',
        },
        movies: { results: [] },
        tv: {
          results: [
            { id: 95479, name: 'Jujutsu Kaisen', first_air_date: '2020-10-03' },
            { id: 2, name: '' },
          ],
        },
      },
      NOW,
    );

    expect(result.company).toEqual({
      tmdbId: 21444,
      name: 'MAPPA',
      logo: 'https://image.tmdb.org/t/p/w300/mappa.png',
      headquarters: 'Suginami, Tokyo',
      homepage: 'https://mappa.co.jp',
    });
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].title).toBe('TV Shows');
    expect(result.rows[0].items.map((item) => item.id)).toEqual(['tmdb-tv-95479']);
  });
});

describe('normalizeTitleSearch', () => {
  test('maps movie hits with tmdb id + year, dropping untitled ones', () => {
    const result = normalizeTitleSearch(
      {
        results: [
          { id: 42, title: "Rabbit's Moon", release_date: '1971-01-01' },
          { id: 7, title: '', release_date: '2000-01-01' },
          { id: 9, title: 'Yearless', release_date: null },
        ],
      },
      'movie',
      NOW,
    );
    expect(result.map((item) => [item.id, item.externalIds.tmdb, item.year])).toEqual([
      ['tmdb-movie-42', 42, 1971],
      ['tmdb-movie-9', 9, undefined],
    ]);
  });
});

describe('normalizeMultiSearch', () => {
  test('keeps movie and tv rows by media_type, drops people', () => {
    const result = normalizeMultiSearch(
      {
        results: [
          { id: 1, media_type: 'movie', title: 'Heat', release_date: '1995-12-15' },
          { id: 2, media_type: 'tv', name: 'Severance', first_air_date: '2022-02-18' },
          { id: 3, media_type: 'person', name: 'Al Pacino' },
        ],
      },
      NOW,
    );
    expect(result.map((item) => [item.id, item.type])).toEqual([
      ['tmdb-movie-1', 'MOVIE'],
      ['tmdb-tv-2', 'TV'],
    ]);
  });
});

/** TMDB release types: 2 Theatrical (limited), 3 Theatrical, 4 Digital, 5 Physical. */
const digital = (iso: string, date: string) => ({
  iso_3166_1: iso,
  release_dates: [{ type: 4, release_date: date }],
});
const physical = (iso: string, date: string) => ({
  iso_3166_1: iso,
  release_dates: [{ type: 5, release_date: date }],
});
const theatrical = (iso: string, date: string) => ({
  iso_3166_1: iso,
  release_dates: [{ type: 3, release_date: date }],
});

describe('earliestReleaseDates', () => {
  test('picks the earliest digital date across regions', () => {
    expect(
      earliestReleaseDates([
        digital('US', '2026-03-04T00:00:00.000Z'),
        digital('FR', '2026-02-11T00:00:00.000Z'),
        digital('JP', '2026-05-20T00:00:00.000Z'),
      ]),
    ).toEqual({ digital: '2026-02-11' });
  });

  test('keeps each kind separately instead of collapsing to one date', () => {
    expect(
      earliestReleaseDates([
        theatrical('US', '2026-01-30T00:00:00.000Z'),
        digital('US', '2026-04-15T00:00:00.000Z'),
        physical('US', '2026-06-09T00:00:00.000Z'),
      ]),
    ).toEqual({
      theatrical: '2026-01-30',
      digital: '2026-04-15',
      physical: '2026-06-09',
    });
  });

  test('limited and wide theatrical share one slot, earliest wins', () => {
    expect(
      earliestReleaseDates([
        {
          iso_3166_1: 'US',
          release_dates: [
            { type: 3, release_date: '2026-01-30T00:00:00.000Z' },
            { type: 2, release_date: '2026-01-16T00:00:00.000Z' },
          ],
        },
      ]),
    ).toEqual({ theatrical: '2026-01-16' });
  });

  test('TV airings and junk dates never make it onto the calendar', () => {
    expect(
      earliestReleaseDates([
        {
          iso_3166_1: 'US',
          release_dates: [
            { type: 6, release_date: '2026-08-01T00:00:00.000Z' },
            { type: 4, release_date: '' },
            { type: 4, release_date: null },
            { type: 5, release_date: 'not a date' },
          ],
        },
      ]),
    ).toBeNull();
  });

  test('degrades silently on an absent or empty payload', () => {
    expect(earliestReleaseDates(undefined)).toBeNull();
    expect(earliestReleaseDates(null)).toBeNull();
    expect(earliestReleaseDates([])).toBeNull();
    expect(earliestReleaseDates([{ iso_3166_1: 'US', release_dates: null }])).toBeNull();
  });
});

describe('normalizeMovieCatalogue release dates', () => {
  test('carries the full release date and the release calendar', () => {
    const result = normalizeMovieCatalogue(
      {
        id: 616,
        title: 'Jinsei',
        release_date: '2026-01-30',
        release_dates: {
          results: [
            {
              iso_3166_1: 'US',
              release_dates: [{ type: 3, release_date: '2026-01-30T00:00:00.000Z' }],
            },
            {
              iso_3166_1: 'US',
              release_dates: [{ type: 4, release_date: '2026-03-11T00:00:00.000Z' }],
            },
          ],
        },
      },
      NOW,
    );
    expect(result?.catalogue.releaseDate).toBe('2026-01-30');
    expect(result?.catalogue.releaseCalendar).toEqual({
      theatrical: '2026-01-30',
      digital: '2026-03-11',
    });
  });

  test('omits both fields entirely when TMDB has neither', () => {
    const result = normalizeMovieCatalogue({ id: 7, title: 'Undated' }, NOW);
    expect(result?.catalogue.releaseDate).toBeUndefined();
    expect(result?.catalogue.releaseCalendar).toBeUndefined();
  });
});

describe('parseTmdbItemId', () => {
  test('inverts the minted id', () => {
    expect(parseTmdbItemId('tmdb-tv-32905')).toEqual({ kind: 'tv', tmdbId: 32905 });
    expect(parseTmdbItemId('tmdb-movie-603')).toEqual({ kind: 'movie', tmdbId: 603 });
  });

  test('rejects every other id shape', () => {
    for (const id of ['trakt-1', 'tmdb-studio-1', 'tmdb-tv-', 'tmdb-tv-x', 'anilist-1']) {
      expect(parseTmdbItemId(id)).toBeNull();
    }
  });
});

describe('normalizePersonDetails edge cases', () => {
  test('keeps a deathday and drops every empty field', () => {
    const { person } = normalizePersonDetails(
      personResponse({
        biography: '',
        birthday: '',
        deathday: '2020-01-01',
        place_of_birth: '',
        known_for_department: '',
      }),
      NOW,
    );
    expect(person).toEqual({
      tmdbId: 500,
      name: 'Tom Cruise',
      headshot: '',
      headshotFull: '',
      deathday: '2020-01-01',
    });
  });

  test('drops every null field', () => {
    const { person } = normalizePersonDetails(
      personResponse({
        biography: null,
        birthday: null,
        deathday: null,
        place_of_birth: null,
        known_for_department: null,
      }),
      NOW,
    );
    expect(person).toEqual({
      tmdbId: 500,
      name: 'Tom Cruise',
      headshot: '',
      headshotFull: '',
    });
  });

  test('tv credits carry the character or job, and skip credits without an id', () => {
    const { tvCredits } = normalizePersonDetails(
      personResponse({
        combined_credits: {
          cast: [
            show(1396, 'Breaking Bad', '2008-01-20', {
              character: 'Walter White',
              credit_id: 'a1',
              episode_count: 62,
            }),
            show(1396, 'Breaking Bad', '2008-01-20', {
              credit_id: 'a2',
              episode_count: 0,
            }),
            show(1396, 'Breaking Bad', '2008-01-20', {
              character: 'Heisenberg',
            }),
          ],
          crew: [show(1396, 'Breaking Bad', '2008-01-20', { credit_id: 'c1' })],
        },
      }),
      NOW,
    );
    expect(tvCredits).toEqual({
      'tmdb-tv-1396': [
        {
          creditId: 'a1',
          kind: 'cast',
          role: 'Walter White',
          episodeCount: 62,
        },
        { creditId: 'a2', kind: 'cast', role: '', episodeCount: null },
        { creditId: 'c1', kind: 'crew', role: '', episodeCount: null },
      ],
    });
  });
});

describe('normalizeCreditEpisodes edge cases', () => {
  test('orders episodes within a season and drops unnumbered or null entries', () => {
    expect(
      normalizeCreditEpisodes({
        media: {
          episodes: [
            { season_number: 2, episode_number: 1 },
            { season_number: 1, episode_number: 3, name: 'Three' },
            null,
            { season_number: 1, episode_number: null, name: 'Lost' },
            { season_number: 1, episode_number: 1, name: 'One' },
          ],
        },
      }),
    ).toEqual([
      { season: 1, number: 1, title: 'One' },
      { season: 1, number: 3, title: 'Three' },
      { season: 2, number: 1, title: '' },
    ]);
  });

  test('a credit without media has no episodes', () => {
    expect(normalizeCreditEpisodes({})).toEqual([]);
  });

  test('keeps episodes already in air order', () => {
    expect(
      normalizeCreditEpisodes({
        media: {
          episodes: [
            { season_number: 1, episode_number: 1, name: 'One' },
            { season_number: 1, episode_number: 2, name: 'Two' },
          ],
        },
      }).map((episode) => episode.title),
    ).toEqual(['One', 'Two']);
  });
});

describe('normalizeCreditRows edge cases', () => {
  test('rows sort by size when the known-for department has no row', () => {
    const rows = normalizeCreditRows(
      personResponse({
        known_for_department: 'Sound',
        combined_credits: {
          cast: [movie(1, 'A', '2001-01-01')],
          crew: [
            movie(2, 'B', '2002-01-01', {
              department: 'Writing',
              job: 'Writer',
            }),
            movie(3, 'C', '2003-01-01', {
              department: 'Writing',
              job: 'Writer',
            }),
            movie(4, 'D', '2004-01-01', {
              department: 'Directing',
              job: 'Director',
            }),
            movie(5, 'E', '2005-01-01', {
              department: 'Directing',
              job: 'Director',
            }),
            movie(6, 'F', '2006-01-01', {
              department: 'Directing',
              job: 'Director',
            }),
          ],
        },
      }),
      NOW,
    );
    expect(rows.map((row) => row.role)).toEqual(['Directing', 'Writing', 'Acting']);
  });

  test('undated credits keep their order ahead of dated ones, shows dated by first air', () => {
    const [row] = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [
            movie(1, 'Dated 2000', '2000-01-01'),
            movie(2, 'Undated A', null),
            show(3, 'Show 2010', '2010-01-01'),
            movie(4, 'Undated B', ''),
            movie(5, 'Dated 2005', '2005-01-01'),
          ],
        },
      }),
      NOW,
    );
    expect(row.items.map((item) => item.title)).toEqual([
      'Undated A',
      'Undated B',
      'Show 2010',
      'Dated 2005',
      'Dated 2000',
    ]);
    expect(row.items[1].releaseDate).toBeUndefined();
    expect(row.items[1].year).toBeUndefined();
  });

  test('merges characters without blanks or repeats', () => {
    const [row] = normalizeCreditRows(
      personResponse({
        combined_credits: {
          cast: [
            show(9, 'Rick and Morty', '2013-12-02', { character: null }),
            show(9, 'Rick and Morty', '2013-12-02', { character: 'Rick' }),
            show(9, 'Rick and Morty', '2013-12-02', { character: '' }),
            show(9, 'Rick and Morty', '2013-12-02', { character: 'Rick' }),
            movie(10, 'Cameo', '2014-01-01'),
          ],
        },
      }),
      NOW,
    );
    expect(row.details).toEqual({
      'tmdb-movie-10': '2014',
      'tmdb-tv-9': '2013 · Rick',
    });
    expect(row.roles).toEqual({ 'tmdb-tv-9': 'Rick' });
  });

  test('a year-zero date carries no year', () => {
    const [row] = normalizeCreditRows(
      personResponse({
        combined_credits: { cast: [movie(1, 'Zero', '0000-01-01')] },
      }),
      NOW,
    );
    expect(row.items[0].year).toBeUndefined();
    expect(row.items[0].releaseDate).toBe('0000-01-01');
  });
});

describe('parseTmdbItemId anchors', () => {
  test('rejects ids with a prefix or a suffix', () => {
    expect(parseTmdbItemId('xtmdb-tv-1')).toBeNull();
    expect(parseTmdbItemId('tmdb-tv-1x')).toBeNull();
  });
});

describe('name matching edge cases', () => {
  test('folds surrounding and repeated whitespace', () => {
    expect(namesMatch('  Tom   Cruise ', 'tom cruise')).toBe(true);
  });

  test('word order swaps whole words, not letters', () => {
    expect(namesMatch('Leon', 'Noel')).toBe(false);
    expect(namesMatch('Ann Marie', 'Annmarie')).toBe(false);
  });

  test('an exact match beats an earlier word-order swap', () => {
    expect(
      pickPersonMatch(
        [
          { tmdbId: 1, name: 'Cruise Tom' },
          { tmdbId: 2, name: 'Tom Cruise' },
        ],
        'Tom Cruise',
      )?.tmdbId,
    ).toBe(2);
  });

  test('person search hits carry a w185 headshot', () => {
    expect(
      normalizePersonSearch({
        results: [{ id: 1, name: 'A', profile_path: '/a.jpg' }],
      }),
    ).toEqual([{ tmdbId: 1, name: 'A', image: 'https://image.tmdb.org/t/p/w185/a.jpg' }]);
  });
});

describe('catalogue edge cases', () => {
  test('a movie carries its native title, imdb id, vote count and card backdrop', () => {
    const result = normalizeMovieCatalogue(
      {
        id: 129,
        title: 'Spirited Away',
        original_title: 'Sen to Chihiro no Kamikakushi',
        imdb_id: 'tt0245429',
        vote_average: 8.5,
        vote_count: 16000,
        genres: [{ id: 1, name: null }],
        runtime: 0,
        production_companies: [
          { id: 10342, name: 'Studio Ghibli' },
          { id: 2, name: null },
        ],
        credits: {
          cast: [{ id: 1, name: 'Rumi Hiiragi', order: 0 }],
          crew: [{ id: 2, name: 'Hayao Miyazaki', profile_path: '/hm.jpg' }],
        },
      },
      NOW,
    );
    expect(result?.catalogue).toEqual({
      id: 'tmdb-movie-129',
      title: 'Spirited Away',
      titles: {
        english: 'Spirited Away',
        native: 'Sen to Chihiro no Kamikakushi',
      },
      coverImage: '',
      backdropImage: '',
      ratings: [{ source: 'tmdb', value: 8.5, scale: 10, votes: 16000 }],
      type: 'MOVIE',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: NOW,
      externalIds: { tmdb: 129, imdb: 'tt0245429' },
    });
    expect(result?.cast.map((member) => member.character)).toEqual(['']);
    expect(result?.crew).toEqual([
      {
        id: 'tmdb-person-2',
        name: 'Hayao Miyazaki',
        job: '',
        headshot: 'https://image.tmdb.org/t/p/w185/hm.jpg',
        tmdbId: 2,
      },
    ]);
    expect(result?.studios).toEqual([
      { id: 'tmdb-studio-10342', name: 'Studio Ghibli', tmdbId: 10342 },
    ]);
  });

  test('an empty or missing imdb id and a missing original title add nothing', () => {
    for (const imdb_id of ['', null]) {
      const result = normalizeMovieCatalogue(
        { id: 1, title: 'A', imdb_id, vote_average: 7, vote_count: 0 },
        NOW,
      );
      expect(result?.catalogue.externalIds).toEqual({ tmdb: 1 });
      expect(result?.catalogue.titles).toEqual({ english: 'A' });
      expect(result?.catalogue.ratings).toEqual([{ source: 'tmdb', value: 7, scale: 10 }]);
    }
  });

  test('a multi-search row with the same or an empty original title gets no titles', () => {
    const result = normalizeMultiSearch(
      {
        results: [
          { id: 1, media_type: 'movie', title: 'Heat', original_title: 'Heat' },
          { id: 2, media_type: 'tv', name: 'Dark', original_name: '' },
          { id: 3, media_type: 'tv', name: 'Shogun', original_name: 'Shōgun' },
          {
            id: 4,
            media_type: 'person',
            name: 'Al Pacino',
            original_name: 'Alfredo Pacino',
          },
        ],
      },
      NOW,
    );
    expect(result.map((item) => [item.id, item.titles])).toEqual([
      ['tmdb-movie-1', undefined],
      ['tmdb-tv-2', undefined],
      ['tmdb-tv-3', { native: 'Shōgun' }],
    ]);
  });

  test('title search items carry overview, votes and a w780 backdrop', () => {
    const [rated, bare, blank] = normalizeTitleSearch(
      {
        results: [
          {
            id: 1,
            title: 'A',
            overview: 'Plot.',
            backdrop_path: '/a.jpg',
            vote_average: 6,
            vote_count: 1,
          },
          {
            id: 2,
            title: 'B',
            overview: null,
            vote_average: 6,
            vote_count: null,
          },
          { id: 3, title: 'C', overview: '', release_date: '' },
        ],
      },
      'movie',
      NOW,
    );
    expect(rated.overview).toBe('Plot.');
    expect(rated.backdropImage).toBe('https://image.tmdb.org/t/p/w780/a.jpg');
    expect(rated.ratings).toEqual([{ source: 'tmdb', value: 6, scale: 10, votes: 1 }]);
    expect(bare).not.toHaveProperty('overview');
    expect(bare.ratings).toEqual([{ source: 'tmdb', value: 6, scale: 10 }]);
    expect(blank).not.toHaveProperty('overview');
    expect(blank).not.toHaveProperty('releaseDate');
  });

  test('a series keeps the creators first and drops unnamed people', () => {
    const result = normalizeTvCatalogue(
      {
        id: 1399,
        name: 'Show',
        status: 'Returning Series',
        seasons: [{}, {}],
        number_of_episodes: 0,
        external_ids: { imdb_id: 'tt0944947' },
        created_by: [
          { id: 1, name: 'Creator' },
          { id: 9, name: null },
        ],
        aggregate_credits: {
          cast: [
            {
              id: 3,
              name: 'Second',
              order: 2,
              roles: [{ character: '' }, { character: 'B' }],
            },
            { id: 4, name: 'First', order: 1, roles: [{}] },
            { id: 5, name: '', order: 0 },
          ],
          crew: [
            {
              id: 2,
              name: 'Director',
              department: 'Directing',
              jobs: [{ job: 'Director' }],
            },
            { id: 6, name: 'Jobless', department: 'Directing', jobs: [{}] },
            { id: 7, name: null, department: 'Directing' },
          ],
        },
      },
      NOW,
    );
    expect(result?.catalogue.id).toBe('tmdb-tv-1399');
    expect(result?.catalogue.seriesEnded).toBe(false);
    expect(result?.catalogue.seasonCount).toBe(2);
    expect(result?.catalogue).not.toHaveProperty('totalEpisodes');
    expect(result?.catalogue).not.toHaveProperty('genres');
    expect(result?.catalogue).not.toHaveProperty('runtime');
    expect(result?.catalogue.externalIds).toEqual({
      tmdb: 1399,
      imdb: 'tt0944947',
    });
    expect(result?.cast.map((member) => [member.name, member.character])).toEqual([
      ['First', ''],
      ['Second', 'B'],
    ]);
    expect(result?.crew.map((member) => [member.name, member.job])).toEqual([
      ['Creator', 'Creator'],
      ['Director', 'Director'],
      ['Jobless', ''],
    ]);
  });

  test('a series with no seasons has no season count, and an untitled one is null', () => {
    const result = normalizeTvCatalogue({ id: 1, name: 'S', seasons: [] }, NOW);
    expect(result?.catalogue).not.toHaveProperty('seasonCount');
    expect(normalizeTvCatalogue({ id: 2 }, NOW)).toBeNull();
  });

  test('cast bills by order, keeps the better billing on a merge, and caps at 15', () => {
    const extras = Array.from({ length: 15 }, (_, index) => ({
      id: 100 + index,
      name: `Extra ${index}`,
      order: 10 + index,
    }));
    const result = normalizeMovieCatalogue(
      {
        id: 1,
        title: 'A',
        credits: {
          cast: [
            { id: 1, name: 'Unbilled', order: null },
            { id: 2, name: 'Lead', order: 9, character: 'Hero' },
            { id: 3, name: 'Second', order: 1 },
            { id: 2, name: 'Lead', order: 0, character: 'Hero' },
            { id: 4, name: null, order: 0 },
            ...extras,
          ],
        },
      },
      NOW,
    );
    expect(result?.cast).toHaveLength(15);
    expect(result?.cast.slice(0, 3).map((member) => [member.name, member.character])).toEqual([
      ['Lead', 'Hero'],
      ['Second', ''],
      ['Extra 0', ''],
    ]);
    expect(result?.cast.some((member) => member.name === 'Unbilled')).toBe(false);
  });

  test('crew merges jobs without blanks or repeats', () => {
    const result = normalizeMovieCatalogue(
      {
        id: 1,
        title: 'A',
        credits: {
          crew: [
            { id: 1, name: 'Auteur', job: '' },
            { id: 1, name: 'Auteur', job: 'Director' },
            { id: 1, name: 'Auteur', job: 'Director' },
            { id: 2, name: '', job: 'Grip' },
          ],
        },
      },
      NOW,
    );
    expect(result?.crew.map((member) => [member.name, member.job])).toEqual([
      ['Auteur', 'Director'],
    ]);
  });

  test('crew caps at 20 people', () => {
    const result = normalizeMovieCatalogue(
      {
        id: 1,
        title: 'A',
        credits: {
          crew: Array.from({ length: 21 }, (_, index) => ({
            id: index,
            name: `Crew ${index}`,
            job: 'Grip',
          })),
        },
      },
      NOW,
    );
    expect(result?.crew).toHaveLength(20);
  });
});

describe('normalizeTvEpisode edge cases', () => {
  test('maps the episode, its still and rating, and bills crew by department', () => {
    const departments = [
      'Lighting',
      'Visual Effects',
      'Costume & Make-Up',
      'Art',
      'Sound',
      'Camera',
      'Editing',
      'Production',
      'Writing',
      'Directing',
    ];
    const result = normalizeTvEpisode(
      {
        episode_number: 3,
        name: 'Three',
        overview: 'Plot.',
        air_date: '2024-01-01',
        runtime: 24,
        still_path: '/s.jpg',
        vote_average: 8,
        vote_count: 10,
        credits: {
          cast: [{ id: 1, name: 'Regular', order: 5 }],
          guest_stars: [
            { id: 2, name: 'Guest B', order: 1, character: 'B' },
            { id: 3, name: 'Guest A', order: 0 },
          ],
          crew: departments.map((department, index) => ({
            id: 10 + index,
            name: department,
            department,
          })),
        },
      },
      9,
    );
    expect(result.episode).toEqual({
      number: 3,
      title: 'Three',
      overview: 'Plot.',
      firstAired: '2024-01-01',
      runtime: 24,
    });
    expect(result.still).toBe('https://image.tmdb.org/t/p/w780/s.jpg');
    expect(result.ratings).toEqual([{ source: 'tmdb', value: 8, scale: 10, votes: 10 }]);
    expect(result.cast.map((member) => [member.name, member.character])).toEqual([
      ['Regular', ''],
      ['Guest A', ''],
      ['Guest B', 'B'],
    ]);
    expect(result.crew.map((member) => member.name)).toEqual([...departments].reverse());
    expect(result.crew.map((member) => member.job)).toEqual(departments.map(() => ''));
  });

  test('falls back to the top-level credits, the given number, and a numbered title', () => {
    const result = normalizeTvEpisode(
      {
        name: '',
        overview: '',
        air_date: '',
        guest_stars: [{ id: 2, name: 'Guest' }],
        crew: [{ id: 3, name: 'Director', department: 'Directing', job: 'Director' }],
      },
      9,
    );
    expect(result.episode).toEqual({ number: 9, title: 'Episode 9' });
    expect(result.still).toBe('');
    expect(result).not.toHaveProperty('ratings');
    expect(result.cast.map((member) => member.name)).toEqual(['Guest']);
    expect(result.crew.map((member) => [member.name, member.job])).toEqual([
      ['Director', 'Director'],
    ]);
  });

  test('an episode with no credits and null fields has no cast or crew', () => {
    const result = normalizeTvEpisode({ overview: null, air_date: null, runtime: null }, 1);
    expect(result.episode).toEqual({ number: 1, title: 'Episode 1' });
    expect(result.cast).toEqual([]);
    expect(result.crew).toEqual([]);
  });
});

describe('normalizeStudioDetails edge cases', () => {
  test('a movie row comes first and empty header fields drop out', () => {
    const result = normalizeStudioDetails(
      {
        company: { id: 1, headquarters: '', homepage: null },
        movies: {
          results: [
            { id: 10, title: 'Film' },
            { id: 11, title: '' },
          ],
        },
        tv: { results: [{ id: 20, name: 'Series' }] },
      },
      NOW,
    );
    expect(result.company).toEqual({ tmdbId: 1, name: '', logo: '' });
    expect(result.rows.map((row) => [row.title, row.items.map((item) => item.id)])).toEqual([
      ['Movies', ['tmdb-movie-10']],
      ['TV Shows', ['tmdb-tv-20']],
    ]);
  });

  test('null headquarters and an empty homepage drop out too', () => {
    const result = normalizeStudioDetails(
      {
        company: { id: 1, name: 'A', headquarters: null, homepage: '' },
        movies: {},
        tv: {},
      },
      NOW,
    );
    expect(result).toEqual({
      company: { tmdbId: 1, name: 'A', logo: '' },
      rows: [],
    });
  });
});

describe('normalizeCompanySearch', () => {
  test('drops nameless companies and carries a w185 logo', () => {
    expect(
      normalizeCompanySearch({
        results: [{ id: 1, name: 'A24', logo_path: '/a24.png' }, { id: 2, name: '' }, { id: 3 }],
      }),
    ).toEqual([
      {
        tmdbId: 1,
        name: 'A24',
        image: 'https://image.tmdb.org/t/p/w185/a24.png',
      },
    ]);
    expect(normalizeCompanySearch({})).toEqual([]);
  });
});
