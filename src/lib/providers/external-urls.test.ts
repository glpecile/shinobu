import { describe, expect, it } from 'bun:test';

import type { ProviderId } from './types';
import {
  letterboxdPersonSlug,
  letterboxdStudioUrl,
  providerItemUrl,
  providerPersonUrl,
  providerStudioUrl,
  tmdbItemUrl,
} from './external-urls';

const ids = (externalIds: Record<string, number | string> = {}) => ({ externalIds });

type UrlItem = Parameters<typeof providerItemUrl>[1];

describe('providerItemUrl', () => {
  it('builds each provider page from its id and the item shape, or null when none fits', () => {
    const cases: [ProviderId, UrlItem, string | null][] = [
      ['trakt', { type: 'MOVIE', ...ids({ trakt: 123 }) }, 'https://trakt.tv/movies/123'],
      [
        'trakt',
        { type: 'TV', ...ids({ tmdb: 456 }) },
        'https://trakt.tv/search/tmdb/456?id_type=show',
      ],
      [
        'trakt',
        { type: 'ANIME', isFilm: true, ...ids({ trakt: 111 }) },
        'https://trakt.tv/movies/111',
      ],
      ['trakt', { type: 'ANIME', ...ids({ trakt: 222 }) }, 'https://trakt.tv/shows/222'],
      ['trakt', { type: 'MOVIE', ...ids() }, null],
      [
        'hardcover',
        { type: 'BOOK', ...ids({ hardcover: 42 }) },
        'https://hardcover.app/id/book/42',
      ],
      ['anilist', { type: 'MANGA', ...ids({ anilist: 789 }) }, 'https://anilist.co/manga/789'],
      [
        'anilist',
        {
          type: 'BOOK',
          ...ids({ hardcover: 61 }),
          bridgedAniList: { id: 143703, title: 'Nisemonogatari' },
        },
        'https://anilist.co/manga/143703',
      ],
      ['anilist', { type: 'ANIME', ...ids({ anilist: 555 }) }, 'https://anilist.co/anime/555'],
      ['anilist', { type: 'ANIME', ...ids() }, null],
      [
        'letterboxd',
        { type: 'MOVIE', ...ids({ letterboxd: 'fight-club' }) },
        'https://letterboxd.com/film/fight-club/',
      ],
      [
        'letterboxd',
        { type: 'ANIME', isFilm: true, ...ids({ tmdb: 321 }) },
        'https://letterboxd.com/tmdb/321',
      ],
      ['letterboxd', { type: 'TV', ...ids({ letterboxd: 'not-a-film', tmdb: 1 }) }, null],
      ['letterboxd', { type: 'MOVIE', ...ids() }, null],
      ['serializd', { type: 'TV', ...ids({ tmdb: 654 }) }, 'https://serializd.com/show/654'],
      ['serializd', { type: 'TV', ...ids() }, null],
      ['simkl', { type: 'TV', ...ids({ simkl: 111 }) }, 'https://simkl.com/tv/111'],
      ['simkl', { type: 'MOVIE', ...ids({ simkl: 222 }) }, 'https://simkl.com/movies/222'],
      ['simkl', { type: 'ANIME', ...ids({ simkl: 333 }) }, 'https://simkl.com/anime/333'],
      [
        'simkl',
        { type: 'ANIME', isFilm: true, ...ids({ simkl: 333 }) },
        'https://simkl.com/anime/333',
      ],
      [
        'simkl',
        { type: 'TV', ...ids({ tmdb: 456 }) },
        'https://api.simkl.com/redirect?tmdb=456&type=show',
      ],
      [
        'simkl',
        { type: 'MOVIE', ...ids({ tmdb: 456 }) },
        'https://api.simkl.com/redirect?tmdb=456&type=movie',
      ],
      [
        'simkl',
        { type: 'ANIME', ...ids({ tmdb: 456 }) },
        'https://api.simkl.com/redirect?tmdb=456&type=anime',
      ],
      ['simkl', { type: 'MANGA', ...ids({ simkl: 1, tmdb: 2 }) }, null],
      ['simkl', { type: 'TV', ...ids({ trakt: 1 }) }, null],
      ['simkl', { type: 'TV', ...ids() }, null],
    ];
    for (const [provider, item, url] of cases) {
      expect({ provider, item, url: providerItemUrl(provider, item) }).toEqual({
        provider,
        item,
        url,
      });
    }
  });
});

describe('tmdbItemUrl', () => {
  it('files films under /movie and series under /tv, links episodes, and skips manga or missing ids', () => {
    expect(tmdbItemUrl({ type: 'MOVIE', ...ids({ tmdb: 12 }) })).toBe(
      'https://www.themoviedb.org/movie/12',
    );
    expect(tmdbItemUrl({ type: 'TV', ...ids({ tmdb: 34 }) })).toBe(
      'https://www.themoviedb.org/tv/34',
    );
    expect(tmdbItemUrl({ type: 'ANIME', isFilm: true, ...ids({ tmdb: 56 }) })).toBe(
      'https://www.themoviedb.org/movie/56',
    );
    expect(tmdbItemUrl({ type: 'ANIME', ...ids({ tmdb: 78 }) })).toBe(
      'https://www.themoviedb.org/tv/78',
    );
    const episode = { season: 1, number: 6 };
    expect(tmdbItemUrl({ type: 'TV', ...ids({ tmdb: 34 }) }, episode)).toBe(
      'https://www.themoviedb.org/tv/34/season/1/episode/6',
    );
    expect(providerItemUrl('trakt', { type: 'TV', ...ids({ trakt: 222 }) }, episode)).toBe(
      'https://trakt.tv/shows/222/seasons/1/episodes/6',
    );
    expect(tmdbItemUrl({ type: 'MOVIE', ...ids() })).toBeNull();
    expect(tmdbItemUrl({ type: 'MANGA', ...ids({ tmdb: 90 }) })).toBeNull();
  });
});

describe('letterboxdPersonSlug', () => {
  it('folds diacritics and separators, collapses whitespace and trims stray hyphens', () => {
    const cases: [string, string][] = [
      ['Joaquín Phoenix', 'joaquin-phoenix'],
      ['Chloë Sevigny', 'chloe-sevigny'],
      ["Lupita Nyong'o", 'lupita-nyong-o'],
      ['WALL·E Doe', 'wall-e-doe'],
      ['Jean-Luc  Godard', 'jean-luc-godard'],
      ['  Bong   Joon Ho  ', 'bong-joon-ho'],
      ['-Wes Anderson-', 'wes-anderson'],
    ];
    for (const [name, slug] of cases)
      expect({ name, slug: letterboxdPersonSlug(name) }).toEqual({ name, slug });
  });
});

describe('providerPersonUrl', () => {
  it('maps the TMDB department to a Letterboxd role, defaulting to actor', () => {
    const cases: [string | undefined, string][] = [
      ['Acting', 'actor'],
      ['Directing', 'director'],
      ['Writing', 'writer'],
      ['Production', 'producer'],
      ['Sound', 'composer'],
      ['Editing', 'editor'],
      ['Camera', 'cinematography'],
      [' directing ', 'director'],
      [undefined, 'actor'],
      ['Visual Effects', 'actor'],
    ];
    for (const [department, role] of cases) {
      expect(
        providerPersonUrl('letterboxd', {
          name: 'Ada Lovelace',
          ...(department == null ? {} : { knownForDepartment: department }),
        }),
      ).toBe(`https://letterboxd.com/${role}/ada-lovelace/`);
    }
    expect(
      providerPersonUrl('letterboxd', { name: '宮崎 駿', knownForDepartment: 'Directing' }),
    ).toBeNull();
  });

  it('links AniList only by a resolved staff id, never a name search', () => {
    expect(providerPersonUrl('anilist', { name: 'Hayao Miyazaki', anilistId: 96_879 })).toBe(
      'https://anilist.co/staff/96879',
    );
    expect(providerPersonUrl('anilist', { name: 'Hayao Miyazaki' })).toBeNull();
    expect(providerPersonUrl('anilist', { name: '宮崎 駿' })).toBeNull();
    expect(providerPersonUrl('anilist', { name: '   ' })).toBeNull();
  });
});

describe('studio URLs', () => {
  it('slugs a Letterboxd studio name and links AniList only by id', () => {
    expect(letterboxdStudioUrl('A24')).toBe('https://letterboxd.com/studio/a24/');
    expect(letterboxdStudioUrl('Studio Ghibli')).toBe(
      'https://letterboxd.com/studio/studio-ghibli/',
    );
    expect(letterboxdStudioUrl('東宝')).toBeNull();
    expect(letterboxdStudioUrl('   ')).toBeNull();
    expect(providerStudioUrl('anilist', { name: 'Studio Ghibli' })).toBeNull();
    expect(providerStudioUrl('anilist', { name: 'Studio Ghibli', anilistId: 21 })).toBe(
      'https://anilist.co/studio/21',
    );
  });
});
