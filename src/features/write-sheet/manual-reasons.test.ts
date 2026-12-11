import { describe, expect, test } from 'bun:test';

import { manualWriteReasons } from './manual-reasons';

describe('manualWriteReasons (plan 0032 R5)', () => {
  test('a platform ban names the platform; a declared-manual verb reads as not yet', () => {
    expect(manualWriteReasons(['letterboxd'], 'watchlist', 'web')).toEqual({
      letterboxd: 'Can’t be added from the web',
    });
    expect(manualWriteReasons(['letterboxd'], 'log', 'web')).toEqual({
      letterboxd: 'Can’t be logged from the web',
    });
    expect(manualWriteReasons(['serializd'], 'watchlist-remove', 'ios')).toEqual({
      serializd: 'Can’t be removed from Shinobu yet',
    });
  });
});
