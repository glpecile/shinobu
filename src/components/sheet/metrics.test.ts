import { expect, test } from 'bun:test';

import { sheetScrollMetrics } from './metrics';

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
