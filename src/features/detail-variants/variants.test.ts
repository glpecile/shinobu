import { describe, expect, it } from 'bun:test';

import { detailVariants } from './variants';

describe('detailVariants', () => {
  it('lists the other pages of a title, minus the one viewed, with source-specific rules', () => {
    expect(
      detailVariants({
        id: 'letterboxd-beast-boy-lone-wolf',
        type: 'MOVIE',
        tmdbTvVariant: 228880,
        externalIds: { letterboxd: 'beast-boy-lone-wolf' },
      }),
    ).toEqual([{ source: 'tmdb', id: 'tmdb-tv-228880', type: 'TV' }]);
    expect(
      detailVariants(
        { id: 'tmdb-tv-228880', type: 'TV', externalIds: { tmdb: 228880 } },
        'beast-boy-lone-wolf',
      ),
    ).toEqual([{ source: 'letterboxd', id: 'letterboxd-beast-boy-lone-wolf', type: 'MOVIE' }]);
    expect(
      detailVariants({
        id: 'trakt-1',
        type: 'TV',
        externalIds: { trakt: 1, tmdb: 209867, anilist: 154587 },
      }),
    ).toEqual([
      { source: 'tmdb', id: 'tmdb-tv-209867' },
      { source: 'anilist', id: 'anilist-154587' },
    ]);
    expect(
      detailVariants({
        id: 'anilist-199',
        type: 'ANIME',
        isFilm: true,
        externalIds: { anilist: 199, tmdb: 129 },
      }),
    ).toEqual([{ source: 'tmdb', id: 'tmdb-movie-129' }]);
    expect(
      detailVariants({
        id: 'tmdb-movie-949',
        type: 'MOVIE',
        externalIds: { tmdb: 949, simkl: 12, letterboxd: 'heat-1995' },
      }),
    ).toEqual([
      { source: 'simkl', id: 'simkl-12' },
      { source: 'letterboxd', id: 'letterboxd-heat-1995' },
    ]);
    expect(
      detailVariants({ id: 'simkl-7', type: 'TV', externalIds: { simkl: 7, letterboxd: 'x' } }),
    ).toEqual([]);
    expect(
      detailVariants({
        id: 'anilist-30013',
        type: 'MANGA',
        externalIds: { anilist: 30013, tmdb: 1 },
      }),
    ).toEqual([]);
  });
});
