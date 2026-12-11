import { expect, test } from 'bun:test';

import { hasAired } from './has-aired';

const NOW = new Date('2026-07-13T12:00:00.000Z');

test('hasAired counts the exact instant and local midnight for dates, never a missing or future value', async () => {
  expect(hasAired(null, NOW)).toBe(false);
  expect(hasAired(undefined, NOW)).toBe(false);
  expect(hasAired('', NOW)).toBe(false);
  expect(hasAired('not a date', NOW)).toBe(false);

  expect(hasAired('2026-07-13T12:00:01.000Z', NOW)).toBe(false);
  expect(hasAired('2027-01-01T00:00:00.000Z', NOW)).toBe(false);

  expect(hasAired('2026-07-13T12:00:00.000Z', NOW)).toBe(true);

  // Local wall-clock `now` on either side of local midnight: UTC-midnight
  // parsing flips one of these on any host that isn't at UTC+0.
  expect(hasAired('2026-07-14', new Date(2026, 6, 14, 0, 0))).toBe(true);
  expect(hasAired('2026-07-14', new Date(2026, 6, 13, 23, 59))).toBe(false);
});
