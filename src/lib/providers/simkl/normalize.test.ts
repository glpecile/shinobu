import { describe, expect, test } from 'bun:test';

import {
  normalizeActivities,
  normalizeAllItems,
  normalizeCalendarFile,
  normalizeLibraryEntry,
  normalizeRatings,
  normalizeSearchIdMatch,
  normalizeTrendingItem,
  normalizeUserSettings,
  type SimklActivitiesRaw,
  type SimklAllItemsEntry,
  type SimklAllItemsResponse,
  type SimklCalendarFile,
  type SimklSearchIdMatch,
  type SimklTrendingItem,
  type SimklUserSettingsRaw,
} from './normalize';

const NOW = '2026-07-31T12:00:00.000Z';

describe('normalizeLibraryEntry', () => {
  const showEntry: SimklAllItemsEntry = {
    status: 'watching',
    watched_episodes_count: 12,
    total_episodes_count: 26,
    added_to_watchlist_at: '2026-05-01T10:00:00Z',
    last_watched_at: '2026-07-20T21:30:00Z',
    last_watched: 'S01E12',
    next_to_watch: 'S01E13',
    next_to_watch_info: {
      title: 'The Red Keep',
      season: 1,
      episode: 13,
      date: '2026-08-03T01:00:00Z',
    },
    seasons: [
      {
        number: 1,
        episodes: [
          { number: 11, watched_at: '2026-07-19T20:00:00Z' },
          { number: 12, watched_at: '2026-07-20T21:30:00Z' },
        ],
      },
    ],
    show: {
      title: 'House of the Dragon',
      poster: '12/127230752d75bc8c3a',
      year: 2022,
      ids: {
        simkl: 1197910,
        slug: 'house-of-the-dragon',
        tmdb: '94997',
        tvdb: '371572',
        imdb: 'tt11198330',
      },
    },
  };

  test('a watching show keeps its item, coerced ids, watched episodes and next-episode pointer', () => {
    const entry = normalizeLibraryEntry(showEntry, 'shows', NOW);
    expect(entry).not.toBeNull();
    expect(entry!.item).toMatchObject({
      id: 'simkl-1197910',
      title: 'House of the Dragon',
      coverImage: 'https://simkl.in/posters/12/127230752d75bc8c3a_m.webp',
      year: 2022,
      type: 'TV',
      currentProgress: 12,
      totalEpisodes: 26,
      lastUpdated: '2026-07-20T21:30:00Z',
      externalIds: {
        simkl: 1197910,
        tmdb: 94997,
        tvdb: 371572,
        imdb: 'tt11198330',
      },
    });
    expect(entry!.item.isFilm).toBeUndefined();
    expect(entry!.status).toBe('watching');
    expect(entry!.watchedKeys.has('1-12')).toBe(true);
    expect(entry!.watchedKeys.has('1-13')).toBe(false);
    expect(entry!.watchedEpisodes).toContainEqual({
      season: 1,
      number: 12,
      watchedAt: '2026-07-20T21:30:00Z',
    });
    expect(entry!.nextToWatch).toEqual({
      season: 1,
      episode: 13,
      title: 'The Red Keep',
      date: '2026-08-03T01:00:00Z',
    });
    expect(entry!.notAiredEpisodes).toBeUndefined();

    expect(
      normalizeLibraryEntry({ ...showEntry, not_aired_episodes_count: 3 }, 'shows', NOW)!
        .notAiredEpisodes,
    ).toBe(3);
    expect(
      normalizeLibraryEntry({ ...showEntry, next_to_watch_info: undefined }, 'shows', NOW)!
        .nextToWatch,
    ).toEqual({ season: 1, episode: 13, date: null });
  });

  test('anime films, anime series, movies and watchlist rows map type, isFilm, progress and lastUpdated', () => {
    const film = normalizeLibraryEntry(
      {
        status: 'completed',
        watched_episodes_count: 1,
        last_watched_at: '2026-07-25T22:00:00Z',
        show: {
          title: 'Demon Slayer: Infinity Castle',
          poster: '24/24b1c1',
          year: 2025,
          anime_type: 'movie',
          ids: { simkl: 2498112, mal: '59192', anilist: '178788', tmdb: '1311031' },
        },
      },
      'anime',
      NOW,
    );
    expect(film).not.toBeNull();
    expect(film!.item.type).toBe('ANIME');
    expect(film!.item.isFilm).toBe(true);
    expect(film!.item.externalIds).toMatchObject({
      simkl: 2498112,
      mal: 59192,
      anilist: 178788,
      tmdb: 1311031,
    });

    const series = normalizeLibraryEntry(
      {
        status: 'watching',
        watched_episodes_count: 3,
        show: {
          title: 'Slime',
          anime_type: 'tv',
          ids: { simkl: 2969868, mal: '59970' },
        },
      },
      'anime',
      NOW,
    );
    expect(series!.item.type).toBe('ANIME');
    expect(series!.item.isFilm).toBeUndefined();

    const movie = normalizeLibraryEntry(
      {
        status: 'completed',
        last_watched_at: '2026-06-01T20:00:00Z',
        movie: {
          title: 'Perfect Blue',
          poster: '99/99aa',
          year: 1997,
          ids: { simkl: 46020, tmdb: 10494 },
        },
      },
      'movies',
      NOW,
    );
    expect(movie!.item.type).toBe('MOVIE');
    expect(movie!.item.currentProgress).toBe(1);
    expect(movie!.item.lastUpdated).toBe('2026-06-01T20:00:00Z');

    const planned = normalizeLibraryEntry(
      {
        status: 'plantowatch',
        added_to_watchlist_at: '2026-07-01T09:00:00Z',
        movie: { title: 'The Odyssey', ids: { simkl: 2604475 } },
      },
      'movies',
      NOW,
    );
    expect(planned!.item.lastUpdated).toBe('2026-07-01T09:00:00Z');
    expect(planned!.status).toBe('plantowatch');
    expect(planned!.addedToWatchlistAt).toBe('2026-07-01T09:00:00Z');

    const bare = normalizeLibraryEntry(
      {
        status: 'plantowatch',
        movie: { title: 'The Odyssey', ids: { simkl: 2604475 } },
      },
      'movies',
      NOW,
    );
    expect(bare!.item.lastUpdated).toBe(NOW);
  });

  test('entries without a simkl id or title drop, junk numeric ids drop, and all-items buckets drop silently', () => {
    expect(
      normalizeLibraryEntry(
        { status: 'watching', show: { title: 'Ghost', ids: {} } },
        'shows',
        NOW,
      ),
    ).toBeNull();
    expect(
      normalizeLibraryEntry({ status: 'watching', show: { ids: { simkl: 1 } } }, 'shows', NOW),
    ).toBeNull();
    expect(normalizeLibraryEntry({ status: 'watching' }, 'shows', NOW)).toBeNull();

    const junk = normalizeLibraryEntry(
      {
        status: 'watching',
        show: {
          title: 'Slime',
          ids: { simkl: 2969868, tmdb: 'not-a-number' },
        },
      },
      'anime',
      NOW,
    );
    expect(junk!.item.externalIds.tmdb).toBeUndefined();

    const raw: SimklAllItemsResponse = {
      shows: [
        {
          status: 'watching',
          watched_episodes_count: 1,
          show: { title: 'A', ids: { simkl: 1 } },
        },
        { status: 'watching' },
      ],
      movies: [
        {
          status: 'completed',
          movie: { title: 'B', ids: { simkl: 2 } },
        },
      ],
    };
    const library = normalizeAllItems(raw, NOW);
    expect(library.shows).toHaveLength(1);
    expect(library.movies).toHaveLength(1);
    expect(library.anime).toHaveLength(0);
    expect(library.shows[0]!.item.id).toBe('simkl-1');
  });
});

describe('normalizeCalendarFile', () => {
  const file: SimklCalendarFile = {
    calendar: [
      {
        simkl_id: 3129753,
        date: '2026-07-30T04:00:00Z',
        finale_type: 3,
        episode: {
          season: 1,
          episode: 4,
          title: 'Mud Burn',
          url: 'https://simkl.com/tv/3129753/the-man-will-burn/season-1/episode-4/',
        },
      },
      {
        simkl_id: 3198551,
        date: '2026-08-02T16:00:00Z',
        finale_type: null,
        episode: { season: 1, episode: 2, title: 'Episode 2' },
      },
      { simkl_id: 2604475, date: '2026-07-15T00:00:00Z', finale_type: null },
    ],
    metadata: {
      '3129753': {
        title: 'The Man Will Burn',
        poster: '11/11aa22',
        ids: { simkl_id: 3129753, tmdb: '271016', tvdb: '467969', imdb: 'tt37118307' },
        total_episodes: 4,
      },
      '3198551': {
        title: 'Mystic Nine',
        poster: '20/203793914f7c3b2d61',
        ids: { simkl_id: 3198551 },
        anime_type: 'tv',
      },
    },
  };

  test('joins metadata by simkl id, flags finales, keeps orphans and drops id-less or undated rows', () => {
    const entries = normalizeCalendarFile(file);
    expect(entries[0]).toMatchObject({
      simklId: 3129753,
      title: 'The Man Will Burn',
      poster: 'https://simkl.in/posters/11/11aa22_m.webp',
      finaleType: 'series',
      episode: { season: 1, number: 4, title: 'Mud Burn' },
      totalEpisodes: 4,
      externalIds: {
        simkl: 3129753,
        tmdb: 271016,
        tvdb: 467969,
        imdb: 'tt37118307',
      },
    });
    expect(entries[1]!.finaleType).toBeUndefined();
    const orphan = entries[2]!;
    expect(orphan.episode).toBeUndefined();
    expect(orphan.simklId).toBe(2604475);
    expect(orphan.title).toBe('');
    expect(orphan.poster).toBe('');
    expect(orphan.externalIds).toEqual({ simkl: 2604475 });

    const kept = normalizeCalendarFile({
      calendar: [
        { simkl_id: 1 },
        { date: '2026-07-30T04:00:00Z' },
        { simkl_id: 2, date: '2026-07-30T04:00:00Z' },
      ],
      metadata: {},
    });
    expect(kept).toHaveLength(1);
    expect(kept[0]!.simklId).toBe(2);
  });
});

describe('normalizeRatings', () => {
  test('maps each source to a 10-point rating and a null answer to none', () => {
    const cases = [
      [
        { simkl: { rating: 8.6, votes: 15013 }, IMDB: { rating: 8.8, votes: 2882936 } },
        [
          { source: 'simkl', value: 8.6, scale: 10, votes: 15013 },
          { source: 'imdb', value: 8.8, scale: 10, votes: 2882936 },
        ],
      ],
      [
        { simkl: { rating: 9.2, votes: 6496 }, MAL: { rating: 9.2, votes: 947307, rank: 1 } },
        [
          { source: 'simkl', value: 9.2, scale: 10, votes: 6496 },
          { source: 'mal', value: 9.2, scale: 10, votes: 947307, rank: 1 },
        ],
      ],
      [null, []],
    ] as const;
    for (const [raw, expected] of cases) {
      expect(normalizeRatings(raw)).toEqual([...expected]);
    }
  });
});

describe('normalizeTrendingItem', () => {
  test('a trending movie or show becomes a feed-card item; id-less items drop', () => {
    const movie: SimklTrendingItem = {
      title: 'The Odyssey',
      poster: '20/20233461737b3bf5ec',
      fanart: '20/20397495e29a88fd8d',
      overview: 'Odysseus sails home.',
      release_date: '07/15/2026',
      genres: ['Adventure'],
      ratings: { simkl: { rating: 8.54, votes: 1161 } },
      ids: {
        simkl_id: 2604475,
        slug: 'the-odyssey',
        imdb: 'tt33764258',
        tmdb: '1368337',
        tvdb: '362547',
      },
    };
    expect(normalizeTrendingItem(movie, 'movies', NOW)).toMatchObject({
      id: 'simkl-2604475',
      title: 'The Odyssey',
      coverImage: 'https://simkl.in/posters/20/20233461737b3bf5ec_m.webp',
      backdropImage: 'https://simkl.in/fanart/20/20397495e29a88fd8d_mobile.webp',
      overview: 'Odysseus sails home.',
      year: 2026,
      genres: ['Adventure'],
      ratings: [{ source: 'simkl', value: 8.54, scale: 10, votes: 1161 }],
      type: 'MOVIE',
      releaseDate: '2026-07-15',
      lastUpdated: NOW,
      externalIds: { simkl: 2604475, tmdb: 1368337, tvdb: 362547, imdb: 'tt33764258' },
    });

    const show = normalizeTrendingItem(
      {
        title: 'House of the Dragon',
        poster: '12/127230752d75bc8c3a',
        total_episodes: 26,
        ids: { simkl_id: 1197910, tmdb: '94997' },
      },
      'tv',
      NOW,
    );
    expect(show!.type).toBe('TV');
    expect(show!.totalEpisodes).toBe(26);

    expect(normalizeTrendingItem({ title: 'Ghost' }, 'movies', NOW)).toBeNull();
  });
});

describe('normalizeSearchIdMatch', () => {
  test('tv and anime-movie matches map type, isFilm and ids; unknown or id-less rows drop', () => {
    const raw: SimklSearchIdMatch = {
      type: 'tv',
      title: 'Breaking Bad',
      poster: '46/4677844b',
      year: 2008,
      total_episodes: 62,
      ids: { simkl: 46021, slug: 'breaking-bad' },
    };
    expect(normalizeSearchIdMatch(raw, NOW)).toMatchObject({
      id: 'simkl-46021',
      title: 'Breaking Bad',
      type: 'TV',
      totalEpisodes: 62,
      externalIds: { simkl: 46021 },
    });

    const film = normalizeSearchIdMatch(
      {
        type: 'anime',
        title: 'Perfect Blue',
        anime_type: 'movie',
        mal: { id: '437' },
        ids: { simkl: 46020, slug: 'perfect-blue' },
      },
      NOW,
    );
    expect(film!.type).toBe('ANIME');
    expect(film!.isFilm).toBe(true);
    expect(film!.externalIds.mal).toBe(437);

    expect(normalizeSearchIdMatch({ type: 'episode', title: 'X' }, NOW)).toBeNull();
    expect(normalizeSearchIdMatch({ type: 'movie', title: 'X', ids: {} }, NOW)).toBeNull();
  });
});

describe('account normalizers', () => {
  test('activities and user settings parse their fields and degrade to nulls, never throw', () => {
    const activities: SimklActivitiesRaw = {
      all: '2026-07-30T06:50:38Z',
      tv_shows: {
        all: '2026-07-29T10:00:00Z',
        removed_from_list: '2026-07-01T00:00:00Z',
      },
      anime: { all: null, removed_from_list: null },
      movies: { all: '2026-07-30T06:50:38Z', removed_from_list: null },
    };
    expect(normalizeActivities(activities)).toEqual({
      all: '2026-07-30T06:50:38Z',
      tvShows: {
        all: '2026-07-29T10:00:00Z',
        removedFromList: '2026-07-01T00:00:00Z',
      },
      anime: { all: null, removedFromList: null },
      movies: { all: '2026-07-30T06:50:38Z', removedFromList: null },
    });
    expect(normalizeActivities({})).toEqual({
      all: null,
      tvShows: { all: null, removedFromList: null },
      anime: { all: null, removedFromList: null },
      movies: { all: null, removedFromList: null },
    });

    const settings: SimklUserSettingsRaw = {
      user: { name: 'gian', avatar: 'https://simkl.in/avatars/1/1_100.jpg' },
      account: { id: 12345, timezone: 'America/Argentina/Buenos_Aires', type: 'free' },
    };
    expect(normalizeUserSettings(settings)).toEqual({
      username: 'gian',
      avatar: 'https://simkl.in/avatars/1/1_100.jpg',
      accountId: 12345,
      timezone: 'America/Argentina/Buenos_Aires',
    });
    expect(normalizeUserSettings({})).toEqual({ username: null });
  });
});
