import { expect, test } from 'bun:test';

import { mergeMediaProgress } from '@/lib/media-progress';
import { watchSummary } from './watch-summary';

test('a series with watched episodes counts as seen without a known total', () => {
  const progress = [20, 25, 26, 0, 0].map((currentProgress) =>
    mergeMediaProgress(
      {
        id: String(currentProgress),
        type: 'TV',
        title: 'Series',
        currentProgress,
        progressUnit: 'episode',
        externalIds: {},
        lastUpdated: '',
        coverImage: '',
      },
      [],
    ),
  );
  expect(progress.every((entry) => !entry.completed)).toBe(true);
  expect(watchSummary(progress, false, false)).toEqual({ seen: 3, label: '3 of 5 series with watch history' });
  expect(watchSummary(progress, false, true).label).toBe('3 of 5 loaded series with watch history');
});

test('films keep their watched label', () => {
  const film = { unit: 'episode', current: 1, watched: true, completed: true } as const;
  expect(watchSummary([film], true, true)).toEqual({ seen: 1, label: '1 of 1 loaded watched' });
});
