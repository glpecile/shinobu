import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import { pickAniListMatch, pickAnimeTmdbMatch, pickMovieMatch } from './pick-movie-match';

function movie(id: string, title: string, year?: number): NormalizedMediaItem {
  return {
    id: `trakt-${id}`,
    title,
    coverImage: '',
    ...(year != null ? { year } : {}),
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-17T00:00:00.000Z',
    externalIds: { trakt: Number(id) },
  };
}

const kubrick = movie('1', '2001: A Space Odyssey', 1968);
const nolan = movie('2', 'The Odyssey', 2026);

describe('pickMovieMatch', () => {
  test('picks the one film that fits the year and title, and no match over a wrong one', () => {
    // The field regression: falling back to the top hit resolved Nolan's
    // The Odyssey (2026) to Kubrick's 2001.
    expect(pickMovieMatch([kubrick], 2026)).toBeNull();
    expect(pickMovieMatch([kubrick, nolan], undefined)).toBe(kubrick);
    expect(pickMovieMatch([{ ...nolan, type: 'TV' }], 2026)).toBeNull();
    expect(pickMovieMatch([], undefined)).toBeNull();

    const jareth = movie('10', 'Labyrinth', 1986);
    const labyrinth2025 = movie('11', 'Labyrinth', 2025);
    const amelie = movie('13', 'Amélie', 2001);
    const motorCity2024 = movie('17', 'Motor City', 2024);
    const cases: [NormalizedMediaItem[], number, string, NormalizedMediaItem | null][] = [
      [[jareth, labyrinth2025], 2025, 'Labyrinth', labyrinth2025],
      [[movie('12', 'Labyrinth of Cinema', 2025), labyrinth2025], 2025, 'Labyrinth', labyrinth2025],
      [[movie('14', 'Amelie and Friends', 2001), amelie], 2001, 'amelie', amelie],
      [[motorCity2024, movie('16', 'Motor City', 2026)], 2025, 'Motor City', null],
      [[motorCity2024, jareth], 2025, 'Motor City', motorCity2024],
      [[movie('19', 'Motor City Blues', 2026), motorCity2024], 2025, 'Motor City', motorCity2024],
    ];
    for (const [results, year, title, expected] of cases) {
      expect(pickMovieMatch(results, year, title)).toBe(expected);
    }
  });
});

describe('pickAnimeTmdbMatch', () => {
  // TMDB's names for AniList 141953 and 165933, which ani.zip doesn't map.
  const show = {
    ...movie('280564', 'False Memory', 2026),
    type: 'TV' as const,
    titles: { native: '记忆管理局' },
  };
  const original = { ...movie('874235', 'False Memory', 2020), titles: { native: '记忆管理局' } };
  const box = movie('901323', 'Undetectable Box', 2019);

  test('matches a series to its show and a single-episode entry to a film, by year', () => {
    const entry = {
      title: 'False Memory (2026)',
      titles: { native: '记忆管理局 (2026)' },
      year: 2026,
      totalEpisodes: 7,
    };
    expect(pickAnimeTmdbMatch([show, original], entry)).toBe(show);
    expect(pickAnimeTmdbMatch([original], { ...entry, year: 2020 })).toBeNull();

    const heiHe = { title: 'Hei He', titles: { english: 'Undetectable Box' }, year: 2019 };
    expect(pickAnimeTmdbMatch([box], { ...heiHe, totalEpisodes: 1 })).toBe(box);
    expect(pickAnimeTmdbMatch([box], { ...heiHe, totalEpisodes: 2 })).toBeNull();
  });

  test('finds the AniList entry behind a TMDB record, the same rule reversed', () => {
    const entry = {
      ...movie('141953', 'False Memory (2026)', 2026),
      type: 'ANIME' as const,
      totalEpisodes: 7,
    };
    const film = { ...entry, title: 'False Memory', year: 2020, isFilm: true };
    expect(pickAniListMatch([entry, film], show)).toBe(entry);
    expect(pickAniListMatch([entry, film], original)).toBe(film);
  });
});
