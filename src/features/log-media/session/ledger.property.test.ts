import { describe, expect, test } from 'bun:test';
import * as fc from 'fast-check';

import type { ProviderWriteOutcome } from '@/lib/core/log/fan-out';
import type { ProviderId } from '@/lib/providers/types';

import { nextRow, uncoveredSkip, withoutSavedLater, type LedgerRow } from './ledger';

const TRACKERS = ['anilist', 'simkl', 'serializd'] as const;
type Mark = 'ok' | 'queued' | 'synced' | 'error' | 'needs-last';

const outcome = (provider: ProviderId, mark: Mark, last: number): ProviderWriteOutcome => {
  switch (mark) {
    case 'synced':
      return { provider, status: 'skipped' };
    case 'error':
      return { provider, status: 'error', message: 'down' };
    case 'needs-last':
      return {
        provider,
        status: 'skipped',
        reason: `Log episode ${last}`,
        unfinished: {
          anilist: Array.from({ length: last }, (_, index) => index + 1),
          simkl: { episodes: [1], evidence: 'combined release' },
          canonical: { unknown: 'no-rows' },
        },
      };
    default:
      return { provider, status: mark };
  }
};

const attemptArb = fc.record({
  episode: fc.integer({ min: 1, max: 4 }),
  trackers: fc.uniqueArray(fc.constantFrom(...TRACKERS), { minLength: 1 }),
  marks: fc.array(fc.constantFrom<Mark>('ok', 'queued', 'synced', 'error'), {
    minLength: 3,
    maxLength: 3,
  }),
});
const sessionArb = fc.record({
  last: fc.integer({ min: 2, max: 4 }),
  attempts: fc.array(attemptArb, { minLength: 1, maxLength: 8 }),
});
type Session = typeof sessionArb extends fc.Arbitrary<infer T> ? T : never;

function run({ last, attempts }: Session) {
  const rows = new Map<number, LedgerRow>();
  for (const { episode, trackers, marks } of attempts) {
    const outcomes = trackers.map((provider, index) =>
      outcome(provider, provider === 'simkl' && episode < last ? 'needs-last' : marks[index], last),
    );
    const started = nextRow(
      rows.get(episode),
      { number: episode },
      { status: 'pending' },
      trackers,
    );
    rows.set(
      episode,
      nextRow(
        started,
        { number: episode },
        {
          status: 'done',
          result: {
            outcomes,
            succeeded: [],
            failed: [],
            skipped: [],
            queued: [],
            rewatch: false,
          },
        },
      ),
    );
  }
  return [...rows.values()];
}

const notes = (rows: readonly LedgerRow[]) =>
  rows.flatMap((row) =>
    row.status === 'done'
      ? row.result.outcomes.filter((entry) => entry.status === 'skipped' && entry.unfinished != null)
      : [],
  );

describe('L1: a skip is hidden only when the last episode went to that tracker (#687, #688)', () => {
  test('generated sessions', () => {
    fc.assert(
      fc.property(sessionArb, (session) => {
        const ledger = run(session);
        const saver = ledger.find(({ episode }) => episode.number === session.last);
        const covered =
          saver != null &&
          (saver.sentTo.includes('simkl') ||
            session.attempts.some(
              ({ episode, trackers, marks }) =>
                episode === session.last &&
                trackers.some((id, index) => id === 'simkl' && marks[index] !== 'error'),
            ));
        const closed = withoutSavedLater(ledger, []);
        expect(notes(closed)).toEqual(covered ? [] : notes(ledger));
        if (saver != null) {
          expect(withoutSavedLater(ledger, [{ number: session.last }])).toEqual(closed);
        }
        expect(uncoveredSkip(ledger) != null).toBe(!covered && notes(ledger).length > 0);
      }),
      { numRuns: 500 },
    );
  });
});

describe('L2: an episode that the chain can still log hides the skip until it starts (#687)', () => {
  test('generated sessions', () => {
    fc.assert(
      fc.property(sessionArb, (session) => {
        const ledger = run({
          ...session,
          attempts: session.attempts.filter(({ episode }) => episode !== session.last),
        });
        expect(notes(withoutSavedLater(ledger, [{ number: session.last }]))).toEqual([]);
      }),
    );
  });
});

describe('L3: the view drops nothing but saved skips, and dropping twice changes nothing (#688)', () => {
  test('generated sessions', () => {
    fc.assert(
      fc.property(sessionArb, (session) => {
        const ledger = run(session);
        const view = withoutSavedLater(ledger, []);
        expect(withoutSavedLater(view, [])).toEqual(view);
        ledger.forEach((row, index) => {
          const shown = view[index];
          if (row.status !== 'done' || shown.status !== 'done') throw new Error('unsettled row');
          const dropped = row.result.outcomes.filter((o) => !shown.result.outcomes.includes(o));
          expect(dropped).toEqual(notes([row]).filter((o) => dropped.includes(o)));
        });
      }),
    );
  });
});
