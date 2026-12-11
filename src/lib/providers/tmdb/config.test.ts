import { describe, expect, test } from 'bun:test';

import { resolveTmdbToken } from './config';

describe('resolveTmdbToken', () => {
  test('the builder token wins, the stored token stands in, and neither means no TMDB', () => {
    expect(resolveTmdbToken({ builder: 'builder-token', stored: 'user-token' })).toBe(
      'builder-token',
    );
    expect(resolveTmdbToken({ builder: 'builder-token', stored: null })).toBe('builder-token');
    expect(resolveTmdbToken({ builder: '', stored: 'user-token' })).toBe('user-token');
    expect(resolveTmdbToken({ builder: '', stored: null })).toBe('');
    expect(resolveTmdbToken({ builder: '', stored: '' })).toBe('');
  });
});
