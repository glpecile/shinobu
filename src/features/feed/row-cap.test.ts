import { describe, expect, test } from 'bun:test';

import { capFeedRow, FEED_ROW_ITEM_CAP } from './row-cap';

describe('capFeedRow', () => {
  test('caps a long row in order and returns a row at or under the cap by identity', () => {
    const capped = capFeedRow(Array.from({ length: 250 }, (_, index) => index));
    expect(capped).toHaveLength(FEED_ROW_ITEM_CAP);
    expect(capped[0]).toBe(0);
    expect(capped.at(-1)).toBe(FEED_ROW_ITEM_CAP - 1);

    const short = [1, 2, 3];
    expect(capFeedRow(short)).toBe(short);
    const exact = Array.from({ length: FEED_ROW_ITEM_CAP }, (_, i) => i);
    expect(capFeedRow(exact)).toBe(exact);
  });
});
