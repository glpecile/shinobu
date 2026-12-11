import { describe, expect, test } from 'bun:test';

import {
  normalizeAniListListEntry,
  normalizeAniListMedia,
  normalizeCurrentAnimeEntry,
  normalizeCurrentMangaEntry,
  normalizeListActivity,
  parseAniListItemId,
  type AniListListActivity,
  type AniListListEntry,
  type AniListMedia,
} from './normalize';

const NOW_ISO = '2026-07-14T00:00:00.000Z';

const SERIES: AniListMedia = {
  id: 21,
  idMal: 21,
  type: 'ANIME',
  format: 'TV',
  title: { english: 'One Piece', romaji: 'ONE PIECE', native: 'ONE PIECE' },
  synonyms: ['OP', null, ''],
  description: 'Gold Roger was known as the <i>Pirate King</i>.<br><br>The end.',
  coverImage: { extraLarge: 'https://img/xl.png', large: 'https://img/l.png' },
  bannerImage: 'https://img/banner.png',
  seasonYear: 1999,
  duration: 24,
  genres: ['Action', 'Adventure'],
  averageScore: 88,
  episodes: null,
  chapters: null,
};

const FILM: AniListMedia = {
  id: 199,
  type: 'ANIME',
  format: 'MOVIE',
  title: { english: 'Spirited Away', romaji: 'Sen to Chihiro no Kamikakushi' },
  startDate: { year: 2001 },
  episodes: 1,
  averageScore: 91,
};

describe('normalizeAniListMedia', () => {
  test('normalizes series, films, romaji-only titles, manga and list entries', () => {
    const item = normalizeAniListMedia(SERIES, NOW_ISO);
    expect(item).toMatchObject({
      id: 'anilist-21',
      title: 'One Piece',
      titles: {
        english: 'One Piece',
        romaji: 'ONE PIECE',
        native: 'ONE PIECE',
      },
      titleAliases: ['OP'],
      coverImage: 'https://img/xl.png',
      backdropImage: 'https://img/banner.png',
      overview: 'Gold Roger was known as the Pirate King.\n\nThe end.',
      year: 1999,
      runtime: 24,
      genres: ['Action', 'Adventure'],
      ratings: [{ source: 'anilist', value: 88, scale: '%' }],
      type: 'ANIME',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: NOW_ISO,
      externalIds: { anilist: 21 },
    });
    expect(item.totalEpisodes).toBeUndefined();
    expect(item.isFilm).toBeUndefined();

    const film = normalizeAniListMedia(FILM, NOW_ISO);
    expect(film.type).toBe('ANIME');
    expect(film.isFilm).toBe(true);
    expect(film.year).toBe(2001);
    expect(film.totalEpisodes).toBe(1);

    const romaji = normalizeAniListMedia(
      { ...FILM, title: { romaji: 'Sen to Chihiro no Kamikakushi' } },
      NOW_ISO,
    );
    expect(romaji.title).toBe('Sen to Chihiro no Kamikakushi');
    expect(romaji.titles).toEqual({ romaji: 'Sen to Chihiro no Kamikakushi' });

    const manga = normalizeAniListMedia(
      {
        id: 30002,
        type: 'MANGA',
        format: 'MANGA',
        title: { romaji: 'Berserk' },
        chapters: 380,
      },
      NOW_ISO,
    );
    expect(manga.type).toBe('MANGA');
    expect(manga.progressUnit).toBe('chapter');
    expect(manga.totalEpisodes).toBe(380);

    const entry: AniListListEntry = {
      status: 'CURRENT',
      progress: 1090,
      repeat: 0,
      updatedAt: 1_752_400_000,
      media: SERIES,
    };
    const listed = normalizeAniListListEntry(entry, NOW_ISO);
    expect(listed.currentProgress).toBe(1090);
    expect(listed.lastUpdated).toBe(new Date(1_752_400_000 * 1000).toISOString());
    const bare = normalizeAniListListEntry({ media: SERIES }, NOW_ISO);
    expect(bare.lastUpdated).toBe(NOW_ISO);
    expect(bare.currentProgress).toBe(0);
  });
});

describe('normalizeListActivity', () => {
  const MANGA: AniListMedia = {
    id: 30002,
    type: 'MANGA',
    format: 'MANGA',
    title: { romaji: 'Berserk' },
    chapters: 380,
  };

  test('turns watch and read activity into log entries with episode detail', () => {
    const watched = normalizeListActivity({
      id: 5001,
      status: 'watched episode 3 - 5 of',
      progress: '3 - 5',
      createdAt: 1_752_000_000,
      media: SERIES,
    });
    expect(watched).toMatchObject({
      id: 'anilist-5001',
      provider: 'anilist',
      episodes: [3, 4, 5],
    });
    expect(watched?.item.type).toBe('ANIME');
    expect(watched?.watchedAt).toBe(new Date(1_752_000_000 * 1000).toISOString());

    expect(
      normalizeListActivity({
        id: 5009,
        status: 'rewatched',
        createdAt: 1_752_000_000,
        media: SERIES,
      })?.rewatch,
    ).toBe(true);

    const cases: {
      activity: AniListListActivity;
      type: 'ANIME' | 'MANGA';
      episodes: number[] | undefined;
    }[] = [
      {
        activity: {
          id: 5002,
          status: 'completed',
          progress: null,
          createdAt: 1,
          media: FILM,
        },
        type: 'ANIME',
        episodes: undefined,
      },
      {
        activity: {
          id: 5007,
          status: 'completed',
          progress: null,
          createdAt: 1,
          media: { ...SERIES, episodes: 12 },
        },
        type: 'ANIME',
        episodes: [12],
      },
      {
        activity: {
          id: 5008,
          status: 'completed',
          progress: null,
          createdAt: 1,
          media: MANGA,
        },
        type: 'MANGA',
        episodes: undefined,
      },
      {
        activity: {
          id: 5006,
          status: 'reread chapter 12 of',
          progress: '12',
          createdAt: 1,
          media: MANGA,
        },
        type: 'MANGA',
        episodes: [12],
      },
      {
        activity: {
          id: 5003,
          status: 'watched episode',
          progress: null,
          createdAt: 1,
          media: SERIES,
        },
        type: 'ANIME',
        episodes: undefined,
      },
      {
        activity: {
          id: 5003,
          status: 'watched episode',
          progress: 'all of them',
          createdAt: 1,
          media: SERIES,
        },
        type: 'ANIME',
        episodes: undefined,
      },
    ];
    for (const { activity, type, episodes } of cases) {
      const entry = normalizeListActivity(activity);
      expect(entry?.item.type).toBe(type);
      expect(entry?.episodes).toEqual(episodes);
    }
    expect(normalizeListActivity(cases[0].activity)?.item.isFilm).toBe(true);
  });

  test('drops plans-to-watch and media-less activity', () => {
    expect(
      normalizeListActivity({
        id: 5004,
        status: 'plans to watch',
        progress: null,
        createdAt: 1_752_000_300,
        media: SERIES,
      }),
    ).toBeNull();
    expect(
      normalizeListActivity({
        id: 5005,
        status: 'watched episode 1 of',
        progress: '1',
        createdAt: 1_752_000_400,
        media: null,
      }),
    ).toBeNull();
  });
});

describe('normalizeCurrentAnimeEntry and normalizeCurrentMangaEntry', () => {
  test('carry the next airing, total, status and entry id', () => {
    const releasing = normalizeCurrentAnimeEntry(
      {
        status: 'CURRENT',
        progress: 5,
        updatedAt: 1_752_000_000,
        media: {
          ...SERIES,
          episodes: 24,
          nextAiringEpisode: { episode: 7, airingAt: 1_784_390_400 },
        },
      },
      NOW_ISO,
    );
    expect(releasing.nextAiring).toEqual({
      episode: 7,
      airingAt: '2026-07-18T16:00:00.000Z',
    });
    expect(releasing.totalEpisodes).toBe(24);
    expect(releasing.item.currentProgress).toBe(5);
    expect(releasing.entryId).toBeUndefined();

    const hiatus = normalizeCurrentAnimeEntry(
      {
        status: 'CURRENT',
        progress: 3,
        media: { ...SERIES, episodes: null, nextAiringEpisode: null },
      },
      NOW_ISO,
    );
    expect(hiatus.nextAiring).toBeNull();
    expect(hiatus.totalEpisodes).toBeNull();

    const planned = normalizeCurrentAnimeEntry(
      {
        id: 9001,
        status: 'PLANNING',
        progress: 0,
        media: {
          ...SERIES,
          episodes: 12,
          nextAiringEpisode: { episode: 5, airingAt: 1_784_390_400 },
          airingSchedule: { nodes: [{ episode: 1, airingAt: 1_784_044_800 }] },
        },
      },
      NOW_ISO,
    );
    expect(planned.status).toBe('PLANNING');
    expect(planned.nextAiring?.episode).toBe(5);
    expect(planned.firstAired).toBe('2026-07-14T16:00:00.000Z');
    expect(planned.entryId).toBe(9001);
    expect(planned.item.externalIds.anilist).toBe(21);

    expect(
      normalizeCurrentAnimeEntry({ progress: 2, media: { ...SERIES, episodes: 12 } }, NOW_ISO)
        .status,
    ).toBe('CURRENT');

    const media: AniListMedia = {
      ...SERIES,
      type: 'MANGA',
      format: 'MANGA',
      chapters: 59,
    };
    const status = (raw?: string) =>
      normalizeCurrentMangaEntry({ status: raw, progress: 12, media }, NOW_ISO).status;
    expect(status('REPEATING')).toBe('REPEATING');
    expect(status('PLANNING')).toBe('PLANNING');
    expect(status(undefined)).toBe('CURRENT');
    expect(
      normalizeCurrentMangaEntry({ id: 9002, status: 'CURRENT', progress: 12, media }, NOW_ISO)
        .entryId,
    ).toBe(9002);
  });
});

test('parseAniListItemId reads only AniList-minted item ids', () => {
  expect(parseAniListItemId('anilist-190143')).toBe(190143);
  expect(parseAniListItemId('tmdb-tv-32905')).toBeNull();
  expect(parseAniListItemId('anilist-')).toBeNull();
});
