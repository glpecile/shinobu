import { expect, test } from 'bun:test';

import {
  type FilmRelease,
  filmReleaseStatus,
  firstRelease,
  hasStartedAiring,
  needsReleaseEnrichment,
  preAiringDisplay,
  seriesPremiere,
  unreleasedFilmLabel,
  watchlistCtaIsPrimary,
} from './release-gate';

// Local noon: a bare release date parses as local midnight, so a UTC-anchored
// "now" would flip these assertions in far-east/far-west timezones.
const NOW = new Date(2026, 6, 27, 12, 0, 0);

test('unreleasedFilmLabel counts the days to a future release', () => {
  const cases: [FilmRelease | undefined, string][] = [
    [{ kind: 'theatrical', date: '2026-08-19' }, 'In theaters in 23 days'],
    [{ kind: 'theatrical', date: '2026-07-28' }, 'In theaters tomorrow'],
    [{ kind: 'theatrical', date: new Date(2026, 6, 27, 23).toISOString() }, 'In theaters today'],
    [{ kind: 'digital', date: '2026-07-30' }, 'Digital in 3 days'],
    [{ kind: 'physical', date: '2026-07-28' }, 'On disc tomorrow'],
    [undefined, 'Not yet released'],
    [{ kind: 'theatrical', date: '2026-07-26' }, 'Not yet released'],
  ];
  for (const [release, label] of cases) {
    expect(unreleasedFilmLabel(release, NOW)).toBe(label);
  }
});

test('firstRelease picks the earliest date and its kind', () => {
  expect(
    firstRelease({
      releaseDate: '2026-08-19',
      releaseCalendar: { theatrical: '2026-08-19', digital: '2026-07-30' },
    }),
  ).toEqual({ kind: 'digital', date: '2026-07-30' });
  expect(
    firstRelease({
      releaseDate: '2026-07-30',
      releaseCalendar: { theatrical: '2026-08-19', digital: '2026-07-30' },
    }),
  ).toEqual({ kind: 'digital', date: '2026-07-30' });
  expect(firstRelease({ releaseDate: '2026-08-19' })).toEqual({
    kind: 'theatrical',
    date: '2026-08-19',
  });
  expect(firstRelease({ releaseDate: '', releaseCalendar: { physical: 'not a date' } })).toBe(
    undefined,
  );
});

test('filmReleaseStatus trusts a real date first, then only a past year', () => {
  expect(filmReleaseStatus({ releaseDate: '2026-07-01' }, NOW)).toBe('released');
  expect(filmReleaseStatus({ releaseDate: '1999-03-31' }, NOW)).toBe('released');
  expect(filmReleaseStatus({ releaseDate: '2026-07-27T00:00:00.000Z' }, NOW)).toBe('released');
  expect(filmReleaseStatus({ releaseDate: '2026-07-27' }, NOW)).toBe('released');
  expect(filmReleaseStatus({ releaseDate: '2026-07-28' }, NOW)).toBe('unreleased');
  expect(filmReleaseStatus({ releaseDate: '2030-01-01' }, NOW)).toBe('unreleased');
  expect(filmReleaseStatus({}, NOW)).toBe('unknown');
  expect(filmReleaseStatus({ releaseDate: '' }, NOW)).toBe('unknown');
  expect(filmReleaseStatus({ releaseDate: 'not a date' }, NOW)).toBe('unknown');
  expect(filmReleaseStatus({ year: 2019 }, NOW)).toBe('released');
  expect(filmReleaseStatus({ year: 2019, releaseDate: 'nonsense' }, NOW)).toBe('released');
  expect(filmReleaseStatus({ year: 2026 }, NOW)).toBe('unknown');
  expect(filmReleaseStatus({ year: 2027 }, NOW)).toBe('unknown');
  expect(filmReleaseStatus({ year: 2019, releaseDate: '2030-01-01' }, NOW)).toBe('unreleased');
  expect(
    filmReleaseStatus(
      {
        releaseDate: '2026-07-28',
        releaseCalendar: { theatrical: '2026-07-28', digital: '2026-07-27' },
      },
      NOW,
    ),
  ).toBe('released');
  expect(filmReleaseStatus({ year: 2026, releaseCalendar: { physical: '2026-07-01' } }, NOW)).toBe(
    'released',
  );
});

test('watchlistCtaIsPrimary only for film-like items with an unknown release', () => {
  expect(watchlistCtaIsPrimary({ type: 'MOVIE' }, NOW)).toBe(true);
  expect(watchlistCtaIsPrimary({ type: 'ANIME', isFilm: true, year: 2030 }, NOW)).toBe(true);
  expect(watchlistCtaIsPrimary({ type: 'MOVIE', releaseDate: '2026-12-25' }, NOW)).toBe(false);
  expect(
    watchlistCtaIsPrimary({ type: 'ANIME', isFilm: true, releaseDate: '2026-12-25' }, NOW),
  ).toBe(false);
  expect(watchlistCtaIsPrimary({ type: 'ANIME', isFilm: false }, NOW)).toBe(false);
  expect(watchlistCtaIsPrimary({ type: 'TV' }, NOW)).toBe(false);
  expect(watchlistCtaIsPrimary({ type: 'MOVIE', releaseDate: '1997-01-01' }, NOW)).toBe(false);
  expect(watchlistCtaIsPrimary({ type: 'MOVIE', year: 2019 }, NOW)).toBe(false);
});

test('needsReleaseEnrichment checks partial Trakt calendar rows for earlier releases', () => {
  expect(
    needsReleaseEnrichment(
      { id: 'trakt-42', type: 'MOVIE', releaseCalendar: { theatrical: '2026-08-28' } },
      NOW,
    ),
  ).toBe(true);
});

test('needsReleaseEnrichment for unknown films and unreleased films without a calendar', () => {
  expect(needsReleaseEnrichment({ type: 'MOVIE', year: 2026 }, NOW)).toBe(true);
  expect(needsReleaseEnrichment({ type: 'MOVIE' }, NOW)).toBe(true);
  expect(needsReleaseEnrichment({ type: 'ANIME', isFilm: true, year: 2026 }, NOW)).toBe(true);
  expect(needsReleaseEnrichment({ type: 'MOVIE', releaseDate: '2026-08-28' }, NOW)).toBe(true);
  expect(
    needsReleaseEnrichment(
      { type: 'MOVIE', releaseDate: '2026-08-28', releaseCalendar: { theatrical: '2026-08-28' } },
      NOW,
    ),
  ).toBe(false);
  expect(needsReleaseEnrichment({ type: 'MOVIE', releaseDate: '2026-07-01' }, NOW)).toBe(false);
  expect(needsReleaseEnrichment({ type: 'MOVIE', year: 2019 }, NOW)).toBe(false);
  expect(needsReleaseEnrichment({ type: 'TV' }, NOW)).toBe(false);
  expect(needsReleaseEnrichment({ type: 'ANIME', year: 2026 }, NOW)).toBe(false);
});

test('hasStartedAiring needs an aired episode or a past release', () => {
  const NOW_2026 = new Date(2026, 8, 12, 12, 0, 0);
  const undated = Array.from({ length: 10 }, () => ({}));
  expect(
    hasStartedAiring({ year: 2026 }, [{ firstAired: '2026-09-01T14:00:00.000Z' }, {}], NOW_2026),
  ).toBe(true);
  expect(hasStartedAiring({ year: 2026 }, undated, NOW_2026)).toBe(false);
  expect(hasStartedAiring({ year: 2026, releaseDate: '2026-12-01' }, undated, NOW_2026)).toBe(
    false,
  );
  expect(hasStartedAiring({ year: 2005 }, [{}, {}], NOW_2026)).toBe(true);
  expect(hasStartedAiring({ releaseDate: '2026-04-05' }, [{}], NOW_2026)).toBe(true);
});

test('preAiringDisplay picks progress, countdown or hidden', () => {
  const cases: [Parameters<typeof preAiringDisplay>, ReturnType<typeof preAiringDisplay>][] = [
    [[{ type: 'MOVIE' }, [], 0, NOW], 'progress'],
    [[{ type: 'ANIME', isFilm: true }, [], 0, NOW], 'progress'],
    [[{ type: 'MANGA' }, [], 0, NOW], 'progress'],
    [[{ type: 'TV' }, [{}, {}], 1, NOW], 'progress'],
    [[{ type: 'TV', releaseDate: '2026-07-01' }, [{}], 0, NOW], 'progress'],
    [[{ type: 'ANIME', year: 2019 }, [{}, {}], 0, NOW], 'progress'],
    [[{ type: 'TV', releaseDate: '2026-08-19' }, undefined, 0, NOW], 'countdown'],
    [[{ type: 'TV', releaseDate: '2026-08-19' }, [{}], 0, NOW], 'countdown'],
    [[{ type: 'TV' }, undefined, 0, NOW], 'progress'],
    [[{ type: 'ANIME', year: 2026 }, undefined, 0, NOW], 'progress'],
    [[{ type: 'ANIME', year: 2026 }, [{ firstAired: '2026-08-19' }, {}], 0, NOW], 'countdown'],
    [[{ type: 'ANIME', year: 2026 }, [{}, {}], 0, NOW], 'hidden'],
    [[{ type: 'TV' }, [], 0, NOW], 'hidden'],
    [
      [{ type: 'TV', releaseDate: '2026-08-19' }, [{ firstAired: '2026-07-20' }], 0, NOW],
      'progress',
    ],
  ];
  for (const [args, display] of cases) {
    expect(preAiringDisplay(...args)).toBe(display);
  }
});

test('seriesPremiere prefers the series date, then the earliest dated episode', () => {
  expect(seriesPremiere({ releaseDate: '2026-08-19' }, [{ firstAired: '2026-08-01' }])).toBe(
    '2026-08-19',
  );
  expect(seriesPremiere({}, [{ firstAired: '2026-08-19' }, { firstAired: '2026-08-01' }, {}])).toBe(
    '2026-08-01',
  );
  expect(seriesPremiere({}, [{}, {}])).toBeUndefined();
});
