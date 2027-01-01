import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as fc from 'fast-check';

import { mediaLinkRoute, mediaLinkUrl } from '@/lib/media-link';
import type { NormalizedMediaItem } from '@/types/media';

import { animeSeasonAt, ANIME_SEASONS, stepAnimeYear } from './anilist/season';
import { getFilmItem } from './letterboxd/film';
import { applyPrimaryMetadata, mergeCatalogueMetadata } from './merge-metadata';
import {
  pickAniListMatch,
  pickAnimeFilmMatch,
  pickAnimeTmdbMatch,
  pickMovieMatch,
} from './pick-movie-match';

const FILM_OF: Record<string, string> = {
  'WALL·E': 'wall-e',
  'Wall-E': 'wall-e',
  Amélie: 'amelie',
  Amelie: 'amelie',
  Hawaii: 'hawaii',
  Hawaiʻi: 'hawaii',
  ビール: 'beer',
  ビル: 'building',
  Dune: 'dune',
  'Dune: Part Two': 'dune 2',
  'DUNE — Part Two': 'dune 2',
};
const TITLES = Object.keys(FILM_OF);

const mediaArb = fc
  .record({
    id: fc.integer({ min: 1, max: 999 }),
    title: fc.constantFrom(...TITLES),
    english: fc.option(fc.constantFrom(...TITLES), { nil: undefined }),
    year: fc.option(fc.integer({ min: 2020, max: 2026 }), { nil: undefined }),
    type: fc.constantFrom('MOVIE' as const, 'TV' as const, 'ANIME' as const),
    film: fc.boolean(),
    episodes: fc.option(fc.integer({ min: 1, max: 3 }), { nil: undefined }),
    overview: fc.option(fc.constantFrom('a', 'b'), { nil: undefined }),
    tmdb: fc.option(fc.integer({ min: 1, max: 9 }), { nil: undefined }),
    anilist: fc.option(fc.integer({ min: 1, max: 9 }), { nil: undefined }),
  })
  .map(
    ({
      id,
      title,
      english,
      year,
      type,
      film,
      episodes,
      overview,
      tmdb,
      anilist,
    }): NormalizedMediaItem => ({
      id: `x-${id}`,
      title,
      ...(english == null ? {} : { titles: { english } }),
      coverImage: '',
      type,
      ...(type === 'ANIME' && film ? { isFilm: true } : {}),
      currentProgress: id,
      progressUnit: 'episode',
      lastUpdated: '2026-01-01T00:00:00Z',
      ...(year == null ? {} : { year }),
      ...(episodes == null ? {} : { totalEpisodes: episodes }),
      ...(overview == null ? {} : { overview }),
      externalIds: { ...(tmdb == null ? {} : { tmdb }), ...(anilist == null ? {} : { anilist }) },
    }),
  );
const resultsArb = fc.array(mediaArb, { maxLength: 8 });

describe('I1: a title match never crosses kinds or years (#13, #431, #436, #437)', () => {
  test('a film search gives a film within a year, and the same title when that year has it', () => {
    fc.assert(
      fc.property(
        resultsArb,
        fc.integer({ min: 2020, max: 2026 }),
        fc.constantFrom(...TITLES),
        (results, year, title) => {
          const match = pickMovieMatch(results, year, title);
          const named = results.some(
            (item) =>
              item.type === 'MOVIE' && item.year === year && FILM_OF[item.title] === FILM_OF[title],
          );
          if (match != null) {
            expect(match.type).toBe('MOVIE');
            expect(Math.abs((match.year ?? 0) - year)).toBeLessThanOrEqual(1);
          }
          if (named) expect(FILM_OF[match?.title ?? '']).toBe(FILM_OF[title]);
          const anime = pickAnimeFilmMatch(results, year, title);
          if (anime != null) expect([anime.isFilm, anime.year]).toEqual([true, year]);
        },
      ),
      { numRuns: 500 },
    );
  });

  test('a spelling variant wins over another film of that year', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(
          ...TITLES.flatMap((title) =>
            TITLES.flatMap((variant) =>
              FILM_OF[variant] === FILM_OF[title]
                ? TITLES.filter((other) => FILM_OF[other] !== FILM_OF[title]).map((other) => ({
                    title,
                    variant,
                    other,
                  }))
                : [],
            ),
          ),
        ),
        ({ title, variant, other }) => {
          const film = (name: string): NormalizedMediaItem => ({
            id: `tmdb-${name}`,
            title: name,
            coverImage: '',
            type: 'MOVIE',
            year: 2024,
            currentProgress: 0,
            progressUnit: 'episode',
            lastUpdated: '2026-01-01T00:00:00Z',
            externalIds: {},
          });
          expect(pickMovieMatch([film(other), film(variant)], 2024, title)?.title).toBe(variant);
        },
      ),
    );
  });

  test('an AniList and TMDB pair is found from both sides or from neither', () => {
    fc.assert(
      fc.property(mediaArb, mediaArb, (left, right) => {
        const entry = { ...left, type: 'ANIME' as const };
        const record = right.type === 'ANIME' ? { ...right, type: 'TV' as const } : right;
        const forward = pickAnimeTmdbMatch([record], entry);
        expect(pickAniListMatch([entry], record) != null).toBe(forward != null);
        if (forward != null) {
          expect(forward.year).toBe(entry.year);
          if (entry.isFilm === true) expect(forward.type).toBe('MOVIE');
          else if (entry.totalEpisodes !== 1) expect(forward.type).toBe('TV');
        }
        expect(pickAnimeTmdbMatch([record, record], entry)).toBeNull();
      }),
      { numRuns: 500 },
    );
  });
});

describe('I2: borrowed metadata never changes what an item is (#158, #410, #467)', () => {
  test('identity, progress and own ids stay, and a second merge changes nothing', () => {
    fc.assert(
      fc.property(mediaArb, mediaArb, (item, other) => {
        for (const merge of [mergeCatalogueMetadata, applyPrimaryMetadata]) {
          const merged = merge(item, other);
          expect(merged).toMatchObject({
            id: item.id,
            title: item.title,
            type: item.type,
            currentProgress: item.currentProgress,
            externalIds: item.externalIds,
          });
          expect(merge(merged, other)).toEqual(merged);
        }
      }),
    );
  });

  test('an AniList cour keeps its own year, text and length', () => {
    fc.assert(
      fc.property(mediaArb, mediaArb, (item, show) => {
        const { isFilm: _isFilm, ...cour } = { ...item, type: 'ANIME' as const };
        const merged = applyPrimaryMetadata(cour, { ...show, type: 'TV' });
        expect([merged.year, merged.overview, merged.totalEpisodes]).toEqual([
          cour.year,
          cour.overview,
          cour.totalEpisodes,
        ]);
      }),
    );
  });
});

describe('I3: a link opens the page it names, or nothing (#571)', () => {
  const idArb = fc.oneof(
    fc.integer({ min: 1, max: 999_999 }).map((id) => `anilist-${id}`),
    fc.stringMatching(/^[a-z0-9]{1,8}(-[a-z0-9]{1,8}){0,2}$/u).map((slug) => `letterboxd-${slug}`),
    fc.integer({ min: 1, max: 9_999_999 }).map((id) => `imdb-tt${id}`),
  );

  test('the address of an item leads back to that item', () => {
    fc.assert(
      fc.property(idArb, (id) => {
        const [provider, ...rest] = id.split('-');
        const url = mediaLinkUrl(id);
        const route = `/details/${provider}/${rest.join('-')}`;
        expect(mediaLinkRoute(url ?? '')).toBe(route);
        expect(mediaLinkRoute(`shinobu://open?url=${encodeURIComponent(url ?? '')}`)).toBe(route);
      }),
    );
  });

  test('any other text gives an app path or null, and never throws', () => {
    fc.assert(
      fc.property(fc.oneof(fc.webUrl({ withQueryParameters: true }), fc.string()), (text) => {
        const route = mediaLinkRoute(text);
        if (route != null) expect(route).toMatch(/^\/(details|episode|person|studio|lists)\//);
      }),
      { numRuns: 300 },
    );
  });
});

describe('I4: anime seasons (#170, #608)', () => {
  const windowArb = fc.record({
    season: fc.constantFrom(...ANIME_SEASONS),
    year: fc.integer({ min: 1961, max: 2030 }),
  });
  const ordinal = ({ season, year }: { season: (typeof ANIME_SEASONS)[number]; year: number }) =>
    year * 4 + ANIME_SEASONS.indexOf(season);

  test('a year step goes the right way, and Fall goes to the next season', () => {
    fc.assert(
      fc.property(windowArb, fc.constantFrom(1 as const, -1 as const), (from, step) => {
        const moved = ordinal(stepAnimeYear(from, step)) - ordinal(from);
        const edge = step === 1 ? 'FALL' : 'WINTER';
        expect(moved).toBe(from.season === edge ? step : step * 4);
      }),
    );
  });

  test('the season changes ten days before the quarter and never goes back', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 3650 }), (day) => {
        const at = (offset: number) => ordinal(animeSeasonAt(new Date(2024, 0, 1 + day + offset)));
        const quarter = (date: Date) => date.getFullYear() * 4 + Math.floor(date.getMonth() / 3);
        expect(at(0)).toBe(quarter(new Date(2024, 0, 1 + day + 10)));
        expect(at(1) - at(0)).toBeOneOf([0, 1]);
      }),
      { numRuns: 300 },
    );
  });
});

describe('I5: Letterboxd runtimes of any length (#663)', () => {
  test('hours and minutes', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 900 }), fc.boolean(), async (minutes, split) => {
        const hours = Math.floor(minutes / 60);
        const duration =
          split && hours > 0
            ? `PT${hours}H${minutes % 60 === 0 ? '' : `${minutes % 60}M`}`
            : `PT${minutes}M`;
        const page = JSON.stringify({ '@type': 'Movie', name: 'Film', duration });
        const item = await Effect.runPromise(
          getFilmItem(
            {
              tmdb: null,
              fetch: async () =>
                new Response(`<script type="application/ld+json">${page}</script>`),
            },
            'film',
          ),
        );
        expect(item?.runtime).toBe(minutes);
      }),
    );
  });
});
