import { describe, expect, test } from 'bun:test';

import { isCleanWriteReport, type WriteReportLike } from './is-clean-report';

function report(partial: Partial<WriteReportLike>): WriteReportLike {
  return { succeeded: [], failed: [], outcomes: [], ...partial };
}

describe('isCleanWriteReport (plan 0032 KTD-3)', () => {
  test('clean only when something landed and nothing is left to read or act on', () => {
    const cases: [WriteReportLike, boolean][] = [
      [
        report({
          succeeded: ['trakt', 'anilist'],
          outcomes: [
            { provider: 'trakt', status: 'ok' },
            { provider: 'anilist', status: 'ok' },
          ],
        }),
        true,
      ],
      [
        report({
          succeeded: ['trakt'],
          failed: ['letterboxd'],
          outcomes: [
            { provider: 'trakt', status: 'ok' },
            { provider: 'letterboxd', status: 'error', message: 'session expired' },
          ],
        }),
        false,
      ],
      [
        report({
          succeeded: ['trakt'],
          outcomes: [
            { provider: 'trakt', status: 'ok' },
            { provider: 'anilist', status: 'skipped', reason: 'already on your watchlist' },
          ],
        }),
        false,
      ],
      [report({ queued: ['trakt'], outcomes: [{ provider: 'trakt', status: 'queued' }] }), true],
      [
        report({
          succeeded: ['trakt'],
          outcomes: [
            { provider: 'trakt', status: 'ok' },
            { provider: 'anilist', status: 'skipped' },
          ],
        }),
        true,
      ],
      [report({}), false],
      [
        report({
          succeeded: ['trakt', 'serializd'],
          outcomes: [
            { provider: 'trakt', status: 'ok' },
            {
              provider: 'serializd',
              status: 'ok',
              reason: 'S1 and S2 are already watched on Serializd',
            },
          ],
        }),
        false,
      ],
    ];
    for (const [row, [input, clean]] of cases.entries()) {
      expect({ row, clean: isCleanWriteReport(input) }).toEqual({ row, clean });
    }
  });
});
