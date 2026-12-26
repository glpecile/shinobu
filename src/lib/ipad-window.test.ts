import { expect, test } from 'bun:test';

import { hasWindowControls } from './ipad-window';

const safari = (version: string) =>
  `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${version} Safari/605.1.15`;

const fullScreen = {
  standalone: true,
  userAgent: safari('26.5'),
  outerWidth: 1032,
  outerHeight: 1376,
  screenWidth: 1032,
  screenHeight: 1376,
};

test('window buttons cover the page only in a floating or tiled iPadOS 26 Home Screen app', () => {
  const floating = { ...fullScreen, outerWidth: 375, outerHeight: 760 };
  expect(hasWindowControls(floating)).toBe(true);
  expect(hasWindowControls({ ...fullScreen, outerWidth: 511, outerHeight: 1253 })).toBe(true);

  expect(hasWindowControls(fullScreen)).toBe(false);
  expect(hasWindowControls({ ...fullScreen, outerWidth: 1376, outerHeight: 1032 })).toBe(false);
  expect(hasWindowControls({ ...floating, standalone: false })).toBe(false);
  expect(hasWindowControls({ ...floating, userAgent: safari('18.6') })).toBe(false);
  expect(
    hasWindowControls({ ...floating, screenWidth: 402, screenHeight: 874, outerHeight: 800 }),
  ).toBe(false);
});
