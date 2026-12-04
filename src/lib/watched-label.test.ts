import { expect, test } from 'bun:test';

import { watchedLabel } from '@/lib/watched-label';
import type { NormalizedMediaItem } from '@/types/media';

test('an anime series reads as watch history, not "Watched"', () => {
  const anime = { type: 'ANIME', title: 'Frieren' } as NormalizedMediaItem;
  expect(watchedLabel(anime)).toBe('Series watch history');
  expect(watchedLabel({ ...anime, isFilm: true })).toBe('Watched');
});
