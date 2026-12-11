import { expect, test } from 'bun:test';

import { mediaItemId, routes } from './routes';

test('a provider-qualified id keeps its cache identity through a resource URL', () => {
  for (const [id, expected] of [
    ['trakt-1', '/details/trakt/1'],
    ['anilist-154587', '/details/anilist/154587'],
    ['simkl-2604475', '/details/simkl/2604475'],
    ['serializd-1396', '/details/serializd/1396'],
    ['letterboxd-heat-1995', '/details/letterboxd/heat-1995'],
    ['tmdb-movie-949', '/details/tmdb/movie-949'],
    ['tmdb-tv-1396', '/details/tmdb/tv-1396'],
    ['imdb-tt0113277', '/details/imdb/tt0113277'],
  ] as const) {
    const path = routes.details(id);
    expect(path).toBe(expected);
    const [, , provider, resourceId] = path.split('/');
    expect(mediaItemId(provider, resourceId)).toBe(id);
  }
  for (const [provider, id] of [
    ['unknown', '1'],
    [['anilist'], '1'],
    ['anilist', ['1']],
    ['letterboxd', '../film'],
    ['letterboxd', 'heat/1995'],
  ]) {
    expect(mediaItemId(provider, id)).toBeNull();
  }
});

test('typed links keep media type and provider filters in the URL', () => {
  expect(routes.details('trakt-1', 'MOVIE')).toBe('/details/trakt/1/movie');
  expect(routes.details('trakt-1', 'TV')).toBe('/details/trakt/1/tv');
  expect(routes.watchlist('letterboxd')).toBe('/watchlist?provider=letterboxd');
});
