import { describe, expect, it } from 'bun:test';

import { providerLinksFor } from './provider-links';

const ids = (externalIds: Record<string, number | string> = {}) => ({ externalIds });

describe('providerLinksFor', () => {
  it('lists the source provider first, then connected ones with a buildable URL, once each', () => {
    const traktMovie = { provider: 'trakt', url: 'https://trakt.tv/movies/1' } as const;
    expect(
      providerLinksFor({ id: 'trakt-1', type: 'MOVIE', ...ids({ trakt: 1, letterboxd: 'heat' }) }, [
        'letterboxd',
      ]),
    ).toEqual([traktMovie, { provider: 'letterboxd', url: 'https://letterboxd.com/film/heat/' }]);
    expect(providerLinksFor({ id: 'trakt', type: 'MOVIE', ...ids({ trakt: 1 }) }, [])).toEqual([
      traktMovie,
    ]);
    expect(
      providerLinksFor({ id: 'trakt-1', type: 'MOVIE', ...ids({ trakt: 1 }) }, ['trakt']),
    ).toEqual([traktMovie]);
    expect(
      providerLinksFor({ id: 'trakt-1', type: 'TV', ...ids({ trakt: 1 }) }, [
        'trakt',
        'letterboxd',
      ]),
    ).toEqual([{ provider: 'trakt', url: 'https://trakt.tv/shows/1' }]);
    expect(
      providerLinksFor({ id: 'tmdb-123', type: 'MOVIE', ...ids({ trakt: 1 }) }, ['trakt']),
    ).toEqual([traktMovie]);
  });
});
