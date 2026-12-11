import { describe, expect, test } from 'bun:test';

import type { LogMediaResult } from '@/features/log-media/fan-out';
import type { ProviderId } from '@/lib/providers/types';

import { resolveQuickLog } from './quick-log-state';

function result(overrides: Partial<LogMediaResult> = {}): LogMediaResult {
  return {
    outcomes: [],
    succeeded: [],
    failed: [],
    skipped: [],
    queued: [],
    rewatch: false,
    ...overrides,
  };
}

const SOURCE: ProviderId = 'trakt';

describe('resolveQuickLog', () => {
  test('advances only when the source provider succeeded or skipped, and names any failure', () => {
    const cases: [LogMediaResult, ReturnType<typeof resolveQuickLog>][] = [
      [result({ succeeded: ['trakt', 'serializd'] }), { phase: 'settling', notice: null }],
      [
        result({ succeeded: ['trakt'], failed: ['serializd'] }),
        { phase: 'settling', notice: 'Failed on Serializd.' },
      ],
      [
        result({ succeeded: ['serializd'], failed: ['trakt'] }),
        { phase: 'failed', notice: 'Failed on Trakt.' },
      ],
      [result({ skipped: ['trakt'], succeeded: [] }), { phase: 'settling', notice: null }],
      [result(), { phase: 'failed', notice: 'Failed on Trakt.' }],
    ];
    for (const [row, [input, expected]] of cases.entries()) {
      expect({ row, state: resolveQuickLog(input, SOURCE) }).toEqual({ row, state: expected });
    }
  });
});
