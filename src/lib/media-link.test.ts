import { describe, expect, test } from 'bun:test';

import { redirectSystemPath } from '@/app/+native-intent';

import { mediaLinkRoute, mediaLinkUrl, parseHardcoverSlugItemId } from './media-link';

describe('incoming media links', () => {
  test.each([
    ['https://letterboxd.com/film/alien/?from=share#crew', '/details/letterboxd/alien'],
    ['https://www.imdb.com/title/tt0078748/?ref_=share', '/details/imdb/tt0078748'],
    ['https://m.imdb.com/title/tt0078748', '/details/imdb/tt0078748'],
    ['https://anilist.co/anime/1/Cowboy-Bebop/', '/details/anilist/1'],
    ['https://anilist.co/manga/30002', '/details/anilist/30002/manga'],
    ['https://hardcover.app/books/no-longer-human', '/details/hardcover/books-no-longer-human'],
    ['https://hardcover.app/authors/osamu-dazai', '/person/hardcover/authors-osamu-dazai'],
    ['https://www.imdb.com/name/nm0000001/?ref_=share', '/person/imdb/nm0000001'],
    ['https://www.imdb.com/es/name/nm3122113/', '/person/imdb/nm3122113'],
    ['https://shinobu.glpecile.xyz/details/tmdb/movie-30017', '/details/tmdb/movie-30017'],
    [
      'shinobu://open?url=https%3A%2F%2Fletterboxd.com%2Ffilm%2Falien%2F',
      '/details/letterboxd/alien',
    ],
  ])('%s opens its exact media item', (path, expected) => {
    for (const initial of [true, false]) {
      expect(redirectSystemPath({ path, initial })).toBe(expected);
    }
  });

  test.each([
    'https://letterboxd.com.evil.example/film/alien/',
    'https://letterboxd.com@evil.example/film/alien/',
    'https://evil.example@letterboxd.com/film/alien/',
    'https://letterboxd.com/film/alien/json/',
    'https://letterboxd.com/gian/film/alien/',
    'https://anilist.co/user/1/',
    'https://www.imdb.com/list/ls000/title/tt0078748/',
    'https://shinobu.glpecile.xyz/redirect?code=abc',
    'https://shinobu.glpecile.xyz.evil.example/details/tmdb/movie-1',
    'https://anilist.co/anime/9007199254740993',
    'shinobu://open?url=javascript%3Aalert(1)',
    'shinobu://open?url=not-a-url',
  ])('rejects unsupported or unsafe input %s', (path) => {
    expect(redirectSystemPath({ path, initial: true })).toBe('/');
  });

  test.each([
    '/details/tmdb-movie-348',
    '/details/tmdb/movie-348',
    'shinobu://details/anilist-1',
    'shinobu://details/anilist/1',
    'exp://localhost:8081/--/details/anilist-1',
  ])('preserves existing routes %s', (path) => {
    expect(redirectSystemPath({ path, initial: false })).toBe(path);
  });

  test.each(['shinobu://redirect?code=abc&state=xyz', 'shinobu://redirect#access_token=abc'])(
    'a live auth callback %s stays on the current screen; a cold start opens it',
    (path) => {
      expect(redirectSystemPath({ path, initial: false })).toBe('');
      expect(redirectSystemPath({ path, initial: true })).toBe(path);
    },
  );
});

describe('mediaLinkRoute', () => {
  test.each([
    ['http://letterboxd.com/film/alien', '/details/letterboxd/alien'],
    ['https://letterboxd.com/film/the-matrix/', '/details/letterboxd/the-matrix'],
    ['https://www.imdb.com/pt-br/title/tt0078748/', '/details/imdb/tt0078748'],
    ['https://www.imdb.com/name/nm0000001', '/person/imdb/nm0000001'],
    ['https://hardcover.app/authors/tolkien', '/person/hardcover/authors-tolkien'],
  ])('%s routes to %s', (url, route) => {
    expect(mediaLinkRoute(url)).toBe(route);
  });

  test.each([
    'https://open/?url=https%3A%2F%2Fletterboxd.com%2Ffilm%2Falien%2F',
    'shinobu://details?url=https%3A%2F%2Fletterboxd.com%2Ffilm%2Falien%2F',
    'https://shinobu.glpecile.xyz/x/details/tmdb/movie-1',
    'https://anilist.www.co/anime/1',
    'https://www.imdb.com/list/name/nm1/',
    'https://www.imdb.com/name/nm1/bio',
    'https://www.imdb.com/title/tt1/reviews',
    'https://anilist.co/user/anime/1',
    'https://anilist.co/anime/1/Title/extra',
    'https://anilist.co/user/1/',
    'https://example.com/books/dune',
    'https://example.com/',
    'https://hardcover.app/x/authors/tolkien',
    'https://hardcover.app/authors/tolkien/books',
    'https://hardcover.app/x/books/dune',
    'https://hardcover.app/books/dune/editions',
    'https://hardcover.app/users/someone',
  ])('%s has no route', (url) => {
    expect(mediaLinkRoute(url)).toBeNull();
  });
});

describe('mediaLinkUrl', () => {
  test.each([
    ['letterboxd-alien', 'https://letterboxd.com/film/alien/'],
    ['letterboxd-the-matrix', 'https://letterboxd.com/film/the-matrix/'],
    ['imdb-tt0078748', 'https://www.imdb.com/title/tt0078748/'],
    ['serializd-123', 'https://serializd.com/show/123'],
    ['hardcover-books-the-hobbit', 'https://hardcover.app/books/the-hobbit'],
    ['hardcover-123', 'https://hardcover.app/id/book/123'],
    ['anilist-123', 'https://anilist.co/anime/123'],
  ])('%s opens %s', (id, url) => {
    expect(mediaLinkUrl(id)).toBe(url);
  });

  test('an AniList manga opens its manga page', () => {
    expect(mediaLinkUrl('anilist-30002', 'MANGA')).toBe('https://anilist.co/manga/30002');
    expect(mediaLinkUrl('anilist-30002', 'ANIME')).toBe('https://anilist.co/anime/30002');
  });

  test.each([
    'xletterboxd-alien',
    'letterboxd-alien/',
    'ximdb-tt1',
    'imdb-tt1x',
    'serializd-0',
    'xserializd-1',
    'serializd-12a',
    'xhardcover-1',
    'hardcover-1x',
    'hardcover-0',
    'xanilist-1',
    'anilist-1x',
    'anilist-0',
    'tmdb-movie-1',
  ])('%s has no external page', (id) => {
    expect(mediaLinkUrl(id)).toBeNull();
  });
});

test('parseHardcoverSlugItemId reads only a whole slug id', () => {
  expect(parseHardcoverSlugItemId('hardcover-books-hobbit')).toBe('hobbit');
  expect(parseHardcoverSlugItemId('hardcover-books-the-hobbit')).toBe('the-hobbit');
  for (const id of [
    'hardcover-12',
    'xhardcover-books-hobbit',
    'hardcover-books-hobbit/',
    'hardcover-books-Hobbit',
    'hardcover-books-the--hobbit',
  ])
    expect(parseHardcoverSlugItemId(id)).toBeNull();
});
