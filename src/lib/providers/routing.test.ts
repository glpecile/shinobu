import { describe, expect, it } from 'bun:test';

import type { MediaType } from '@/types/media';
import { PROVIDERS } from './registry';
import type { ProviderId } from './types';
import {
  listProviderFor,
  providersForFeed,
  providersForWrite,
  resolveWriteTargets,
  splitWriteTargets,
  unmatchedWriteTargets,
  type WriteCapability,
} from './routing';

const ALL: readonly ProviderId[] = ['trakt', 'anilist', 'letterboxd'];
const ALL4: readonly ProviderId[] = ['trakt', 'anilist', 'letterboxd', 'serializd'];
const ALL5: readonly ProviderId[] = ['trakt', 'anilist', 'letterboxd', 'serializd', 'simkl'];

const ids = (externalIds: Record<string, number | string> = {}) => ({ externalIds });

type Item = Parameters<typeof providersForWrite>[0];

describe('providersForWrite', () => {
  it('a log fans out to every connected provider the item type and ids reach', () => {
    const cases: [string, Item, readonly ProviderId[], ProviderId[]][] = [
      [
        'Letterboxd TV variant stays Letterboxd-only',
        { type: 'MOVIE', tmdbTvVariant: 228880, ...ids({ letterboxd: 'beast-boy-lone-wolf' }) },
        ALL5,
        ['letterboxd'],
      ],
      [
        'unmapped anime film',
        { type: 'ANIME', isFilm: true, ...ids({ anilist: 1 }) },
        ALL,
        ['anilist'],
      ],
      [
        'TV reverse-mapped to AniList',
        { type: 'TV', ...ids({ trakt: 1, anilist: 2 }) },
        ALL,
        ['trakt', 'anilist'],
      ],
      [
        'movie with isFilm',
        { type: 'MOVIE', isFilm: true, ...ids({ trakt: 1 }) },
        ALL,
        ['trakt', 'letterboxd'],
      ],
      [
        'movie-side anime film never reaches Serializd',
        { type: 'MOVIE', ...ids({ trakt: 1, tmdb: 2, anilist: 3 }) },
        ALL4,
        ['trakt', 'anilist', 'letterboxd'],
      ],
      ['TV', { type: 'TV', ...ids({ trakt: 1 }) }, ALL5, ['trakt', 'serializd', 'simkl']],
      ['movie', { type: 'MOVIE', ...ids({ trakt: 1 }) }, ALL5, ['trakt', 'letterboxd', 'simkl']],
      [
        'unmapped anime series',
        { type: 'ANIME', ...ids({ anilist: 1 }) },
        ALL5,
        ['anilist', 'simkl'],
      ],
      [
        'mapped anime series',
        { type: 'ANIME', ...ids({ anilist: 1, tmdb: 2 }) },
        ALL5,
        ['trakt', 'anilist', 'serializd', 'simkl'],
      ],
      [
        'mapped anime film',
        { type: 'ANIME', isFilm: true, ...ids({ anilist: 1, tmdb: 2 }) },
        ALL5,
        ['trakt', 'anilist', 'letterboxd', 'simkl'],
      ],
      ['manga', { type: 'MANGA', ...ids({ anilist: 1 }) }, ALL5, ['anilist']],
    ];
    for (const [name, item, connected, expected] of cases) {
      expect({ name, targets: providersForWrite(item, connected, 'log') }).toEqual({
        name,
        targets: expected,
      });
    }
  });

  it('a reading item routes to every provider whose id it carries', () => {
    const connected: readonly ProviderId[] = [...ALL5, 'hardcover'];
    expect(providersForWrite({ type: 'BOOK', ...ids({ hardcover: 1 }) }, connected, 'log')).toEqual(
      ['hardcover'],
    );
    const bridged = { type: 'BOOK' as const, ...ids({ hardcover: 1, anilist: 2 }) };
    expect(providersForWrite({ ...bridged, anilistVolume: 1 }, connected, 'log')).toEqual([
      'anilist',
      'hardcover',
    ]);
    expect(providersForWrite(bridged, connected, 'log')).toEqual(['hardcover']);
    expect(unmatchedWriteTargets(bridged, connected)).toEqual(['anilist']);
    expect(providersForWrite(bridged, connected, 'watchlist-remove')).toEqual(['hardcover']);
    const card = { ...bridged, bridgedAniList: { id: 2, title: 'Nisemonogatari' } };
    expect(providersForWrite(card, connected, 'watchlist-remove')).toEqual([
      'anilist',
      'hardcover',
    ]);
    expect(providersForWrite({ type: 'BOOK', ...ids() }, connected, 'log')).toEqual([]);
    expect(providersForWrite({ type: 'MANGA', ...ids() }, connected, 'log')).toEqual([]);
  });

  it('tracking: a series writes to AniList, Serializd and Simkl; films and manga have nothing to pause', () => {
    expect(
      splitWriteTargets({ type: 'TV', ...ids({ trakt: 1, anilist: 2 }) }, ALL5, 'ios', 'tracking'),
    ).toEqual({ writable: ['anilist', 'serializd', 'simkl'], manual: ['trakt'] });
    expect(
      providersForWrite(
        { type: 'ANIME', isFilm: true, ...ids({ anilist: 1, tmdb: 2 }) },
        ALL5,
        'tracking',
      ),
    ).toEqual([]);
    expect(providersForWrite({ type: 'MANGA', ...ids({ anilist: 1 }) }, ALL5, 'tracking')).toEqual(
      [],
    );
  });
});

describe('splitWriteTargets', () => {
  it('splits writable and manual targets by platform, verb and the Letterboxd userscript', () => {
    const movie = { type: 'MOVIE' as const, ...ids({ trakt: 1 }) };
    const tv = { type: 'TV' as const, ...ids({ trakt: 1 }) };
    const cases: [
      Item,
      readonly ProviderId[],
      string,
      WriteCapability,
      boolean,
      { writable: ProviderId[]; manual: ProviderId[] },
    ][] = [
      [
        movie,
        ['trakt', 'letterboxd'],
        'web',
        'log',
        false,
        { writable: ['trakt'], manual: ['letterboxd'] },
      ],
      [
        movie,
        ['trakt', 'letterboxd'],
        'ios',
        'log',
        false,
        { writable: ['trakt', 'letterboxd'], manual: [] },
      ],
      [movie, ALL4, 'ios', 'watchlist', false, { writable: ['trakt', 'letterboxd'], manual: [] }],
      [movie, ALL4, 'web', 'watchlist', false, { writable: ['trakt'], manual: ['letterboxd'] }],
      [
        { type: 'ANIME', isFilm: true, ...ids({ anilist: 1, tmdb: 2 }) },
        ALL4,
        'ios',
        'watchlist',
        false,
        { writable: ['trakt', 'anilist', 'letterboxd'], manual: [] },
      ],
      [
        tv,
        ALL5,
        'ios',
        'watchlist',
        false,
        { writable: ['trakt', 'serializd', 'simkl'], manual: [] },
      ],
      [
        tv,
        ALL5,
        'ios',
        'watchlist-remove',
        false,
        { writable: ['trakt', 'simkl'], manual: ['serializd'] },
      ],
    ];
    for (const capability of ['log', 'watchlist', 'watchlist-remove'] as const) {
      cases.push([
        { type: 'MOVIE', ...ids({ tmdb: 348 }) },
        ['letterboxd'],
        'web',
        capability,
        true,
        { writable: ['letterboxd'], manual: [] },
      ]);
    }
    for (const [item, connected, platform, capability, userscript, expected] of cases) {
      expect(splitWriteTargets(item, connected, platform, capability, userscript)).toEqual(
        expected,
      );
    }
  });

  it("'none' is the only way out of both buckets", () => {
    const serializd = PROVIDERS.serializd;
    const original = serializd.watchlistWrite;
    serializd.watchlistWrite = 'none';
    try {
      expect(
        splitWriteTargets({ type: 'TV', ...ids({ trakt: 1 }) }, ALL4, 'ios', 'watchlist'),
      ).toEqual({ writable: ['trakt'], manual: [] });
      expect(splitWriteTargets({ type: 'TV', ...ids({ trakt: 1 }) }, ALL4, 'ios', 'log')).toEqual({
        writable: ['trakt', 'serializd'],
        manual: [],
      });
    } finally {
      serializd.watchlistWrite = original;
    }
  });

  it('resolves watchlist-remove from watchlistRemove independently of watchlistWrite', () => {
    const letterboxd = PROVIDERS.letterboxd;
    const original = letterboxd.watchlistRemove;
    letterboxd.watchlistRemove = 'manual';
    try {
      const item = { type: 'MOVIE' as const, ...ids({ trakt: 1 }) };
      expect(splitWriteTargets(item, ALL4, 'ios', 'watchlist-remove')).toEqual({
        writable: ['trakt'],
        manual: ['letterboxd'],
      });
      expect(splitWriteTargets(item, ALL4, 'ios', 'watchlist')).toEqual({
        writable: ['trakt', 'letterboxd'],
        manual: [],
      });
    } finally {
      letterboxd.watchlistRemove = original;
    }
  });

  it('puts every applicable provider in exactly one bucket', () => {
    const fixtures: [Item, MediaType[]][] = [
      [{ type: 'MOVIE', ...ids({ trakt: 1 }) }, ['MOVIE']],
      [{ type: 'TV', ...ids({ trakt: 1 }) }, ['TV']],
      [{ type: 'MANGA', ...ids({ anilist: 1 }) }, ['MANGA']],
      [{ type: 'ANIME', ...ids({ anilist: 1 }) }, ['ANIME']],
      [{ type: 'ANIME', ...ids({ anilist: 1, tvdb: 2 }) }, ['ANIME', 'TV']],
      [{ type: 'ANIME', isFilm: true, ...ids({ anilist: 1, tmdb: 2 }) }, ['ANIME', 'MOVIE']],
      [{ type: 'MOVIE', ...ids({ trakt: 1, anilist: 2 }) }, ['MOVIE', 'ANIME']],
    ];
    for (const [item, types] of fixtures) {
      for (const capability of ['log', 'watchlist', 'watchlist-remove'] as const) {
        const { writable, manual } = splitWriteTargets(item, ALL5, 'web', capability);
        const applicable = ALL5.filter((id) =>
          types.some((type) => PROVIDERS[id].mediaTypes.includes(type)),
        );
        expect([...writable, ...manual].toSorted()).toEqual(applicable.toSorted());
        expect(writable.filter((id) => manual.includes(id))).toEqual([]);
      }
    }
  });
});

describe('registry flags', () => {
  it('Simkl canRead gates the feed and canWrite gates the log fan-out', () => {
    const simkl = PROVIDERS.simkl;
    const { canRead, canWrite } = simkl;
    try {
      simkl.canRead = false;
      expect(providersForFeed(ALL5)).toEqual(['trakt', 'anilist', 'letterboxd', 'serializd']);
      simkl.canRead = canRead;
      simkl.canWrite = false;
      expect(providersForWrite({ type: 'TV', ...ids({ trakt: 1 }) }, ALL5, 'log')).toEqual([
        'trakt',
        'serializd',
      ]);
    } finally {
      simkl.canRead = canRead;
      simkl.canWrite = canWrite;
    }
  });
});

describe('resolveWriteTargets', () => {
  it('never resolves a manual target, even when a caller forces it', () => {
    const heat = { type: 'MOVIE' as const, ...ids({ trakt: 1, letterboxd: 'heat' }) };
    expect(
      resolveWriteTargets(heat, ['trakt', 'letterboxd'], {
        capability: 'log',
        onlyProviders: ['letterboxd'],
        platform: 'web',
      }),
    ).toEqual([]);
    expect(
      resolveWriteTargets(heat, ['trakt', 'letterboxd'], {
        capability: 'log',
        onlyProviders: ['letterboxd'],
        platform: 'ios',
      }),
    ).toEqual(['letterboxd']);
    const tv = { type: 'TV' as const, ...ids({ trakt: 1 }) };
    expect(
      resolveWriteTargets(tv, ALL4, { capability: 'watchlist-remove', platform: 'ios' }),
    ).toEqual(['trakt']);
    expect(
      resolveWriteTargets(tv, ALL4, {
        capability: 'watchlist-remove',
        onlyProviders: ['serializd'],
        platform: 'ios',
      }),
    ).toEqual([]);
    for (const capability of ['log', 'watchlist', 'watchlist-remove'] as const) {
      expect(
        resolveWriteTargets({ type: 'MOVIE', ...ids({ tmdb: 348 }) }, ['letterboxd'], {
          platform: 'web',
          capability,
          letterboxdUserscript: true,
        }),
      ).toEqual(['letterboxd']);
    }
  });
});

describe('listProviderFor', () => {
  it('sends films to Letterboxd, shows to Serializd and books to Hardcover, only when connected', () => {
    expect(listProviderFor({ type: 'MOVIE' }, ALL4)).toBe('letterboxd');
    expect(listProviderFor({ type: 'ANIME', isFilm: true }, ALL4)).toBe('letterboxd');
    expect(listProviderFor({ type: 'ANIME' }, ALL4)).toBe('serializd');
    expect(listProviderFor({ type: 'TV' }, ALL4)).toBe('serializd');
    expect(listProviderFor({ type: 'TV' }, ALL)).toBeNull();
    expect(listProviderFor({ type: 'MANGA' }, ALL4)).toBeNull();
    expect(listProviderFor({ type: 'BOOK', ...ids({ hardcover: 1 }) }, ['hardcover'])).toBe(
      'hardcover',
    );
    expect(listProviderFor({ type: 'BOOK', ...ids({}) }, ['hardcover'])).toBeNull();
    expect(listProviderFor({ type: 'BOOK', ...ids({ hardcover: 1 }) }, ALL4)).toBeNull();
  });
});

describe('unmatchedWriteTargets', () => {
  it('lists the movie trackers for an anime film until a movie or TV id is known', () => {
    expect(
      unmatchedWriteTargets({ type: 'ANIME', isFilm: true, ...ids({ anilist: 1 }) }, ALL5),
    ).toEqual(['trakt', 'letterboxd']);
    expect(
      unmatchedWriteTargets({ type: 'ANIME', isFilm: true, ...ids({ anilist: 1, tmdb: 2 }) }, ALL5),
    ).toEqual([]);
  });
});
