import { expect, mock, test } from 'bun:test';

import type { NormalizedDiaryEntry } from '@/types/media';

mock.module('react-native-mmkv', () => ({ createMMKV: () => ({}) }));
const { withDiaryDates } = await import('./diary-dates');

const log = {
  id: 'anilist-1',
  provider: 'anilist',
  watchedAt: '2026-12-01T20:00:00.000Z',
  item: {
    id: 'anilist-9',
    title: 'Show',
    coverImage: '',
    type: 'ANIME',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-12-01T00:00:00.000Z',
    externalIds: { anilist: 9 },
  },
} satisfies NormalizedDiaryEntry;

test('a saved date moves only its own log', () => {
  const entries = [log];
  expect(withDiaryDates(entries, new Map([['other', '2026-11-01T00:00:00.000Z']]))[0]).toBe(log);
  expect(
    withDiaryDates(entries, new Map([['anilist-1', '2026-11-20T20:00:00.000Z']]))[0].watchedAt,
  ).toBe('2026-11-20T20:00:00.000Z');
});
