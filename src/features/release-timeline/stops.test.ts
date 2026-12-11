import { describe, expect, test } from 'bun:test';

import { releaseStops } from './stops';

// Local noon, not a UTC instant: `hasAired` parses a bare TMDB date as local
// midnight, so a UTC-anchored "now" would flip these assertions in timezones
// far enough east or west.
const NOW = new Date(2026, 6, 27, 12, 0, 0);

describe('releaseStops', () => {
  test('orders stops by date, then by rollout order, and drops anything that is not a calendar day', () => {
    expect(releaseStops(undefined, NOW)).toEqual([]);
    expect(releaseStops({}, NOW)).toEqual([]);

    const stops = releaseStops(
      {
        theatrical: '2024-02-27',
        digital: '2024-04-16',
        physical: '2024-05-14',
      },
      NOW,
    );
    expect(stops.map((stop) => [stop.label, stop.date])).toEqual([
      ['In theaters', '2024-02-27'],
      ['Digital', '2024-04-16'],
      ['Physical', '2024-05-14'],
    ]);
    expect(stops.every((stop) => !stop.upcoming)).toBe(true);
    expect(stops.every((stop) => stop.relative == null)).toBe(true);

    expect(
      releaseStops({ theatrical: '2026-03-01', digital: '2025-11-04' }, NOW).map(
        (stop) => stop.kind,
      ),
    ).toEqual(['digital', 'theatrical']);
    expect(
      releaseStops({ physical: '2024-04-16', digital: '2024-04-16' }, NOW).map((stop) => stop.kind),
    ).toEqual(['digital', 'physical']);
    expect(releaseStops({ theatrical: '2024-02-27T00:00:00.000Z', digital: 'soon' }, NOW)).toEqual(
      [],
    );
  });

  test('a future date is upcoming with a countdown; a release landing today is released', () => {
    const stops = releaseStops({ theatrical: '2026-06-12', digital: '2026-08-08' }, NOW);
    expect(stops[0]).toEqual({
      kind: 'theatrical',
      label: 'In theaters',
      date: '2026-06-12',
      upcoming: false,
    });
    expect(stops[1]).toEqual({
      kind: 'digital',
      label: 'Digital',
      date: '2026-08-08',
      upcoming: true,
      relative: 'In 12 days',
    });

    const [today] = releaseStops({ digital: '2026-07-27' }, NOW);
    expect(today?.upcoming).toBe(false);
    expect(today?.relative).toBeUndefined();
  });
});
