import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import { isRetryable, retryCountFor, retryDelay } from '@/state/queries/query-client';
import { hasAired } from '@/lib/time/has-aired';

import { normalizeAnimeEpisodes } from './anilist/episodes';
import { ProviderAuthError, ProviderNetworkError, ProviderRateLimitError } from './errors';
import { buildAlignment, watchedKeysInLayout } from './mapping/alignment';
import { resolveWriteTargets, unmatchedWriteTargets } from './routing';
import type { ProviderId } from './types';

const range = (length: number) => Array.from({ length }, (_, index) => index + 1);
const idArb = fc.option(fc.integer({ min: 1, max: 99 }), { nil: undefined });
const TRACKERS = ['trakt', 'simkl', 'anilist', 'letterboxd', 'serializd'] as const;

describe('R1: an anime log reaches each tracker that takes it, or the sheet names the tracker (#437, #439, #440)', () => {
  test('generated anime and trackers on a phone', () => {
    fc.assert(
      fc.property(
        fc.record({ anilist: fc.constant(1), tmdb: idArb, tvdb: idArb, mal: idArb }),
        fc.boolean(),
        fc.uniqueArray(fc.constantFrom<ProviderId>(...TRACKERS)),
        (externalIds, isFilm, connected) => {
          const item = { type: 'ANIME' as const, isFilm, externalIds };
          const sent = resolveWriteTargets(item, connected, { capability: 'log', platform: 'ios' });
          const named = unmatchedWriteTargets(item, connected);
          const wrongKind = isFilm ? 'serializd' : 'letterboxd';
          expect([...sent, ...named].toSorted()).toEqual(
            connected.filter((provider) => provider !== wrongKind).toSorted(),
          );
        },
      ),
      { numRuns: 300 },
    );
  });

  test('a picked tracker is the only one that gets the log', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('MOVIE' as const, 'TV' as const),
        fc.uniqueArray(fc.constantFrom<ProviderId>(...TRACKERS)),
        fc.constantFrom<ProviderId>(...TRACKERS),
        (type, connected, only) => {
          const targets = resolveWriteTargets({ type, externalIds: { tmdb: 1 } }, connected, {
            capability: 'log',
            platform: 'ios',
            onlyProviders: [only],
          });
          expect(targets.every((provider) => provider === only)).toBe(true);
          expect(targets).not.toContain(type === 'TV' ? 'letterboxd' : 'serializd');
        },
      ),
    );
  });
});

describe('R2: a failed read runs again only when a new try can help (#225, #377)', () => {
  test('generated failures', () => {
    fc.assert(
      fc.property(
        fc.option(fc.integer({ min: 400, max: 599 }), { nil: undefined }),
        fc.option(fc.boolean(), { nil: undefined }),
        (status, retryable) => {
          const error = new ProviderNetworkError({
            provider: 'anilist',
            cause: new Error('down'),
            ...(status == null ? {} : { status }),
            ...(retryable == null ? {} : { retryable }),
          });
          const final = retryable === false || status === 404 || status === 410;
          expect(isRetryable(error)).toBe(!final);
          expect(retryCountFor(error)).toBe(final ? 0 : 3);
        },
      ),
    );
    expect(retryCountFor(new ProviderRateLimitError({ provider: 'anilist' }))).toBe(0);
    expect(retryCountFor(new ProviderAuthError({ provider: 'trakt', refreshFailed: true }))).toBe(
      0,
    );
  });

  test('the delay grows and stays under 30 seconds', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 40 }), (attempt) => {
        const full = Math.min(1000 * 2 ** attempt, 30_000);
        expect(retryDelay(attempt)).toBeGreaterThanOrEqual(full / 2);
        expect(retryDelay(attempt)).toBeLessThanOrEqual(full);
      }),
    );
  });
});

describe('R3: every episode of a finished single-day release has its date (#406)', () => {
  test('generated releases', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 24 }),
        fc.boolean(),
        fc.integer({ min: 1, max: 28 }),
        (count, scheduled, day) => {
          const date = { year: 2026, month: 3, day };
          const airingAt = Date.UTC(2026, 2, day, 12) / 1000;
          const { episodes } = normalizeAnimeEpisodes({
            episodes: count,
            status: 'FINISHED',
            startDate: date,
            endDate: date,
            airingSchedule: { edges: scheduled ? [{ node: { episode: 1, airingAt } }] : [] },
          });
          expect(episodes.map(({ number }) => number)).toEqual(range(count));
          const later = new Date(2026, 3, 1);
          expect(episodes.every(({ firstAired }) => hasAired(firstAired, later))).toBe(true);
        },
      ),
    );
  });
});

describe('R4: progress on one cour marks only the episodes of that cour (#162, #171)', () => {
  test('generated shows', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 24 }),
        fc.integer({ min: 1, max: 24 }),
        fc.integer({ min: 0, max: 30 }),
        fc.boolean(),
        (before, length, progress, split) => {
          const season = split ? 2 : 1;
          const offset = split ? 0 : before;
          const map = new Map(
            range(length).map((n) => [n, { season, number: offset + n, absolute: before + n }]),
          );
          const layout = split
            ? [
                { season: 1, episodeCount: Math.max(before, 1) },
                { season: 2, episodeCount: length },
              ]
            : [{ season: 1, episodeCount: before + length }];
          expect([...watchedKeysInLayout(layout, buildAlignment({ table: map }), progress)]).toEqual(
            range(Math.min(progress, length)).map((n) => `${season}-${offset + n}`),
          );
        },
      ),
    );
  });
});
