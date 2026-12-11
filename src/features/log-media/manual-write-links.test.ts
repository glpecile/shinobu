import { expect, test } from 'bun:test';

import {
  errorOutcomeLinks,
  manualLinkForOutcome,
  manualRowsFor,
  splitSkippedOutcomes,
} from './manual-write-links';

const ids = (externalIds: Record<string, number | string> = {}) => ({ externalIds });
const item = { type: 'MOVIE' as const, ...ids({ letterboxd: 'heat' }) };

test('manual rows link the film, or the provider home when no item URL can be built (R4)', () => {
  expect(manualRowsFor(['letterboxd'], item)).toEqual([
    { provider: 'letterboxd', url: 'https://letterboxd.com/film/heat/' },
  ]);
  expect(manualRowsFor(['letterboxd'], { type: 'MOVIE', ...ids() })).toEqual([
    { provider: 'letterboxd', url: 'https://letterboxd.com' },
  ]);
});

test('errors and reasoned skips get a manual link; reconcile skips do not', () => {
  expect(
    manualLinkForOutcome({ provider: 'letterboxd', status: 'error', message: 'boom' }, item),
  ).toBe('https://letterboxd.com/film/heat/');
  expect(
    manualLinkForOutcome(
      { provider: 'letterboxd', status: 'skipped', reason: 'season unresolved' },
      item,
    ),
  ).toBe('https://letterboxd.com/film/heat/');
  expect(manualLinkForOutcome({ provider: 'letterboxd', status: 'skipped' }, item)).toBeNull();
  expect(
    errorOutcomeLinks(
      [
        { provider: 'letterboxd', status: 'error', message: 'boom' },
        { provider: 'serializd', status: 'error', message: 'no url' },
        { provider: 'trakt', status: 'ok' },
        { provider: 'anilist', status: 'skipped', reason: 'x' },
      ],
      item,
    ),
  ).toEqual([{ provider: 'letterboxd', url: 'https://letterboxd.com/film/heat/' }]);
  expect(
    splitSkippedOutcomes([
      { provider: 'trakt', status: 'skipped' },
      { provider: 'serializd', status: 'skipped', reason: 'season unresolved' },
      { provider: 'anilist', status: 'ok' },
      { provider: 'letterboxd', status: 'error', message: 'boom' },
    ]),
  ).toEqual({
    reconcileSkipped: ['trakt'],
    reasonedSkips: [{ provider: 'serializd', status: 'skipped', reason: 'season unresolved' }],
  });
});
