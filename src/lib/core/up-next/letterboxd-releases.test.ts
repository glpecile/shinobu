import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { mergeCatalogueMetadata } from '@/lib/providers/merge-metadata';
import type { NormalizedMediaItem, ReleaseCalendar } from '@/types/media';

import { letterboxdReleaseInputs, selectReleaseCandidates } from './letterboxd-releases';

type ResolveWatchlistFilm = Parameters<typeof letterboxdReleaseInputs>[2];

const releaseInputs = (...args: Parameters<typeof letterboxdReleaseInputs>) =>
  Effect.runPromise(letterboxdReleaseInputs(...args));

function film(slug: string, year?: number): NormalizedMediaItem {
  return {
    id: `letterboxd-${slug}`,
    title: slug.replaceAll('-', ' '),
    coverImage: '',
    ...(year != null ? { year } : {}),
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-27T00:00:00.000Z',
    externalIds: { letterboxd: slug },
  };
}

function catalogue(params: {
  title: string;
  year: number;
  tmdb: number;
  theatrical?: string;
  digital?: string;
  physical?: string;
}): NormalizedMediaItem {
  const releaseCalendar: ReleaseCalendar = {
    ...(params.theatrical != null ? { theatrical: params.theatrical } : {}),
    ...(params.digital != null ? { digital: params.digital } : {}),
    ...(params.physical != null ? { physical: params.physical } : {}),
  };
  return {
    id: `tmdb-${params.tmdb}`,
    title: params.title,
    coverImage: 'https://image.tmdb.org/poster.jpg',
    year: params.year,
    type: 'MOVIE',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-27T00:00:00.000Z',
    externalIds: { tmdb: params.tmdb },
    ...(Object.keys(releaseCalendar).length > 0 ? { releaseCalendar } : {}),
  };
}

const NOW = new Date('2026-07-27T12:00:00.000Z');

function alwaysResolve(record: NormalizedMediaItem): ResolveWatchlistFilm {
  return (candidate) => Effect.succeed(mergeCatalogueMetadata(candidate, record));
}

describe('selectReleaseCandidates', () => {
  test('keeps this year and later plus yearless films, up to the cap', () => {
    const films = [
      film('past', 2024),
      film('last-year', 2025),
      film('this-year', 2026),
      film('next-year', 2027),
      film('unscheduled'),
    ];

    const kept = selectReleaseCandidates(films, NOW).map((item) => item.id);

    expect(kept).toEqual([
      'letterboxd-this-year',
      'letterboxd-next-year',
      'letterboxd-unscheduled',
    ]);

    const upcoming = Array.from({ length: 50 }, (_, index) => film(`upcoming-${index}`, 2026));
    expect(selectReleaseCandidates([film('old', 1999), ...upcoming], NOW)).toEqual(
      upcoming.slice(0, 30),
    );
  });
});

describe('letterboxdReleaseInputs', () => {
  test('one film yields one input per dated theatrical or digital release, tagged letterboxd', async () => {
    const inputs = await releaseInputs(
      [film('the-drama', 2026)],
      NOW,
      alwaysResolve(
        catalogue({
          title: 'The Drama',
          year: 2026,
          tmdb: 1234,
          theatrical: '2026-07-31',
          digital: '2026-09-04',
        }),
      ),
    );

    expect(inputs).toEqual([
      {
        item: expect.objectContaining({ id: 'letterboxd-the-drama' }),
        kind: 'theatrical',
        date: '2026-07-31',
        source: 'letterboxd',
      },
      {
        item: expect.objectContaining({ id: 'letterboxd-the-drama' }),
        kind: 'digital',
        date: '2026-09-04',
        source: 'letterboxd',
      },
    ]);
    expect(inputs[0]?.item.externalIds.tmdb).toBe(1234);

    const discOnly = await releaseInputs(
      [film('disc-only', 2026)],
      NOW,
      alwaysResolve(
        catalogue({
          title: 'Disc Only',
          year: 2026,
          tmdb: 22,
          physical: '2026-08-11',
        }),
      ),
    );
    expect(discOnly).toEqual([]);

    const undated = await releaseInputs(
      [film('undated', 2026)],
      NOW,
      alwaysResolve(catalogue({ title: 'Undated', year: 2026, tmdb: 9 })),
    );
    expect(undated).toEqual([]);
  });

  test('runs at most four resolves at once, and a rejected one costs only that film (R7)', async () => {
    let inFlight = 0;
    let peak = 0;
    const films = Array.from({ length: 30 }, (_, index) => film(`upcoming-${index}`, 2026));

    await releaseInputs(films, NOW, () =>
      Effect.promise(async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await Promise.resolve();
        inFlight -= 1;
        return null;
      }),
    );

    expect(peak).toBeLessThanOrEqual(4);

    const dated = catalogue({
      title: 'Survivor',
      year: 2026,
      tmdb: 7,
      theatrical: '2026-08-01',
    });

    const survived = await releaseInputs(
      [film('broken', 2026), film('survivor', 2026)],
      NOW,
      (candidate) =>
        candidate.id === 'letterboxd-broken'
          ? Effect.fail(new Error('TMDB 503'))
          : Effect.succeed(mergeCatalogueMetadata(candidate, dated)),
    );

    expect(survived).toHaveLength(1);
    expect(survived[0]?.item.id).toBe('letterboxd-survivor');
  });
});
