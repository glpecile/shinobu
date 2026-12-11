import { expect, test } from 'bun:test';

import {
  formatDayHeading,
  formatLocalTime,
  formatRelativeDay,
  localDayAt,
  localDayOffset,
} from './relative-day';

/**
 * Every case fixes `now` and builds instants with local-time constructors, so
 * the suite asserts *calendar-day* behavior in whatever timezone it runs in —
 * the same property Up Next depends on (todos/006).
 */
function localInstant(year: number, month: number, day: number, hours = 0, minutes = 0): string {
  return new Date(year, month - 1, day, hours, minutes).toISOString();
}

const NOW = new Date(2026, 6, 23, 14, 30); // Thu 2026-07-23, 14:30 local

test('relative days count local calendar days and label today, tomorrow, the next days and the past', async () => {
  expect(localDayOffset(localInstant(2026, 7, 23, 0, 5), NOW)).toBe(0);

  // 9h35m later in elapsed time, but the next calendar day — the off-by-one
  // a naive "hours / 24" would get wrong.
  expect(localDayOffset(localInstant(2026, 7, 24, 0, 5), NOW)).toBe(1);

  expect(localDayOffset(localInstant(2026, 7, 29, 3, 0), NOW)).toBe(6);
  expect(localDayOffset(localInstant(2026, 7, 30, 3, 0), NOW)).toBe(7);
  expect(localDayOffset(localInstant(2026, 7, 22, 23, 0), NOW)).toBe(-1);

  expect(localDayOffset('2026-07-23', NOW)).toBe(0);
  expect(localDayOffset('2026-07-24', NOW)).toBe(1);

  expect(localDayOffset(null, NOW)).toBeNull();
  expect(localDayOffset('', NOW)).toBeNull();
  expect(localDayOffset('not a date', NOW)).toBeNull();

  expect(formatRelativeDay(localInstant(2026, 7, 23, 21, 0), NOW)).toBe('Today');

  expect(formatRelativeDay(localInstant(2026, 7, 24, 0, 30), NOW)).toBe('Tomorrow');

  expect(formatRelativeDay(localInstant(2026, 7, 29, 12, 0), NOW)).toBe('In 6 days');

  expect(formatRelativeDay(localInstant(2026, 7, 22, 12, 0), NOW)).toBe('Yesterday');
  expect(formatRelativeDay(localInstant(2026, 7, 20, 12, 0), NOW)).toBe('3 days ago');

  expect(formatRelativeDay(undefined, NOW)).toBeNull();
});

test('local air times render on a 24-hour clock, and day headings turn to weekday names after two days', async () => {
  expect(formatLocalTime(localInstant(2026, 7, 24, 21, 30))).toBe('21:30');
  // Zero-padded on both halves, so badges keep one width across a row.
  expect(formatLocalTime(localInstant(2026, 7, 24, 9, 5))).toBe('09:05');
  expect(formatLocalTime(localInstant(2026, 7, 24, 0, 15))).toBe('00:15');

  // It parses to local midnight for ordering — showing "00:00" would
  // invent an air time the provider never stated.
  expect(formatLocalTime('2026-07-24')).toBeNull();

  expect(formatLocalTime(null)).toBeNull();
  expect(formatLocalTime('')).toBeNull();
  expect(formatLocalTime('not a date')).toBeNull();

  expect(formatDayHeading(0, localDayAt(0, NOW))).toBe('Today');
  expect(formatDayHeading(1, localDayAt(1, NOW))).toBe('Tomorrow');
  expect(formatDayHeading(2, localDayAt(2, NOW))).toBe('Saturday');

  {
    const day = localDayAt(3, NOW);
    expect(day.getFullYear()).toBe(2026);
    expect(day.getMonth()).toBe(6);
    expect(day.getDate()).toBe(26);
    expect(day.getHours()).toBe(0);
  }
});
