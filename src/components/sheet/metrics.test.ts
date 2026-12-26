import { expect, test } from 'bun:test';

import { screenCornerRadius, sheetScrollMetrics } from './metrics';

const CAP = 800;

test('a sheet hugs its content up to the cap and scrolls only past it', async () => {
  expect(sheetScrollMetrics(null, CAP)).toEqual({
    height: undefined,
    scrollEnabled: false,
  });

  expect(sheetScrollMetrics(240, CAP)).toEqual({
    height: 240,
    scrollEnabled: false,
  });

  expect(sheetScrollMetrics(CAP, CAP)).toEqual({
    height: CAP,
    scrollEnabled: false,
  });

  expect(sheetScrollMetrics(2400, CAP)).toEqual({
    height: CAP,
    scrollEnabled: true,
  });
});

test('only a known iPhone screen has a corner for the sheet to follow', () => {
  expect(screenCornerRadius(402, 874, 3)).toBe(62);
  expect(screenCornerRadius(414, 896, 2)).toBe(41.5);
  expect(screenCornerRadius(414, 896, 3)).toBe(39);
  expect(screenCornerRadius(414, 896, 1)).toBeNull();
  expect(screenCornerRadius(1032, 1376, 2)).toBeNull();
  expect(screenCornerRadius(375, 667, 2)).toBeNull();
});
