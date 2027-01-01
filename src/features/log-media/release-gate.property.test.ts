import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import { localDay, localDayAt } from '@/lib/time/relative-day';

import {
  filmReleaseStatus,
  firstRelease,
  hasStartedAiring,
  preAiringDisplay,
  unreleasedFilmLabel,
} from './release-gate';
import { nextEpisodeFromSimklEntry, unairedEpisodeLabel } from './series-next-episode';

const nowArb = fc
  .record({ day: fc.integer({ min: 0, max: 730 }), minute: fc.integer({ min: 0, max: 1439 }) })
  .map(({ day, minute }) => new Date(2026, 0, 1 + day, 0, minute));
const offsetArb = fc.integer({ min: -400, max: 400 });
const optional = <T>(arb: fc.Arbitrary<T>) => fc.option(arb, { nil: undefined });
const offsetsArb = fc.record({
  theatrical: optional(offsetArb),
  digital: optional(offsetArb),
  physical: optional(offsetArb),
  release: optional(offsetArb),
});

const dated = (offsets: Record<string, number | undefined>, now: Date) => {
  const date = (key: string) => {
    const offset = offsets[key];
    return offset == null ? undefined : localDay(localDayAt(offset, now));
  };
  return {
    releaseDate: date('release'),
    releaseCalendar: {
      theatrical: date('theatrical'),
      digital: date('digital'),
      physical: date('physical'),
    },
  };
};

describe('G1: the earliest date of any kind unlocks a film (#216, #638)', () => {
  test('generated calendars', () => {
    fc.assert(
      fc.property(nowArb, offsetsArb, (now, offsets) => {
        const item = dated(offsets, now);
        const known = Object.values(offsets).filter((offset) => offset != null);
        const earliest = Math.min(...known);
        const status = known.length === 0 ? 'unknown' : earliest <= 0 ? 'released' : 'unreleased';
        expect(filmReleaseStatus(item, now)).toBe(status);
        expect(firstRelease(item)?.date).toBe(
          known.length === 0 ? undefined : localDay(localDayAt(earliest, now)),
        );
      }),
    );
  });
});

describe('G2: a countdown counts calendar days, over clock changes too (#103, #237)', () => {
  const zone = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = 'America/New_York';
  });
  afterAll(() => {
    if (zone == null) delete process.env.TZ;
    else process.env.TZ = zone;
  });

  test('films and episodes', () => {
    fc.assert(
      fc.property(nowArb, fc.integer({ min: 0, max: 400 }), (now, offset) => {
        const date = localDay(localDayAt(offset, now));
        const when = offset === 0 ? 'today' : offset === 1 ? 'tomorrow' : `in ${offset} days`;
        expect(unreleasedFilmLabel({ kind: 'digital', date }, now)).toBe(`Digital ${when}`);
        expect(unairedEpisodeLabel('E1', date, now)).toBe(`E1 airs ${when}`);
      }),
    );
  });
});

describe('G3: a series shows progress once it airs or has a log, and only then (#146, #224, #237)', () => {
  test('generated series', () => {
    fc.assert(
      fc.property(
        nowArb,
        fc.array(optional(offsetArb), { maxLength: 6 }),
        fc.integer({ min: 0, max: 2 }),
        fc.constantFrom('TV' as const, 'ANIME' as const),
        (now, offsets, logged, type) => {
          const episodes = offsets.map((offset) =>
            offset == null ? {} : { firstAired: localDay(localDayAt(offset, now)) },
          );
          const aired = offsets.some((offset) => offset != null && offset <= 0);
          const scheduled = offsets.some((offset) => offset != null);
          expect(hasStartedAiring({}, episodes, now)).toBe(aired);
          expect(preAiringDisplay({ type }, episodes, logged, now)).toBe(
            aired || logged > 0 ? 'progress' : scheduled ? 'countdown' : 'hidden',
          );
        },
      ),
    );
  });
});

describe('G4: a show with no aired episode never offers a log or a rewatch (#146)', () => {
  test('generated Simkl entries', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 30 }), fc.nat(30), fc.nat(30), (total, a, b) => {
        const notAired = Math.min(a, total);
        const progress = Math.min(b, total - notAired);
        const item = { currentProgress: progress, totalEpisodes: total };
        const next = nextEpisodeFromSimklEntry(item, { notAiredEpisodes: notAired });
        const aired = total - notAired;
        expect(next?.unaired ?? false).toBe(aired === 0);
        expect(next?.rewatch ?? false).toBe(aired > 0 && progress === aired);
      }),
    );
  });
});
