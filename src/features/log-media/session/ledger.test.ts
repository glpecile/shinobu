import { expect, test } from 'bun:test';

import type { ProviderWriteOutcome } from '@/lib/core/log/fan-out';

import {
  isCleanRow,
  nextRow,
  uncoveredSkip,
  withoutSavedLater,
  type LedgerOutcome,
  type LedgerRow,
} from './ledger';

const done = (number: number, ...outcomes: ProviderWriteOutcome[]): LedgerRow => ({
  episode: { number },
  sentTo: outcomes.map(({ provider }) => provider),
  reached: [],
  status: 'done',
  result: {
    outcomes,
    succeeded: outcomes.flatMap(({ provider, status }) => (status === 'ok' ? [provider] : [])),
    failed: outcomes.flatMap(({ provider, status }) => (status === 'error' ? [provider] : [])),
    skipped: [],
    queued: [],
    rewatch: false,
  },
});
const saved = { provider: 'anilist', status: 'ok' } as const;
const note = {
  provider: 'simkl',
  status: 'skipped',
  reason: 'Log episode 2',
  unfinished: {
    anilist: [1, 2],
    simkl: { episodes: [1], evidence: 'combined release' },
    canonical: { unknown: 'no-rows' },
  },
} satisfies ProviderWriteOutcome;
const clean = (ledger: LedgerRow[], ahead: { number: number }[] = []) =>
  withoutSavedLater(ledger, ahead).map(isCleanRow);

test('the skip of episode 1 goes away when the chain logs episode 2 to the same tracker', () => {
  const second = done(2, saved, { provider: 'simkl', status: 'ok' });
  expect(clean([done(1, saved, note), second])).toEqual([true, true]);
  expect(clean([done(1, note), done(2, { provider: 'simkl', status: 'ok' })])).toEqual([
    true,
    true,
  ]);
  expect(clean([done(1, saved, note)], [{ number: 1 }, { number: 2 }])).toEqual([true]);
});

test('the skip stays for episode 1 alone and when episode 2 left the tracker out', () => {
  expect(clean([done(1, saved, note)])).toEqual([false]);
  expect(clean([done(1, saved, note), done(2, saved)])).toEqual([false, true]);
});

test('a failed episode 2 is the only problem, and other skips stay', () => {
  const failed = done(2, saved, { provider: 'simkl', status: 'error', message: 'down' });
  expect(clean([done(1, saved, note), failed])).toEqual([true, false]);
  const other = { provider: 'serializd', status: 'skipped', reason: 'no match' } as const;
  const rows = withoutSavedLater(
    [done(1, saved, note, other), done(2, saved, { provider: 'simkl', status: 'ok' })],
    [],
  );
  expect(rows[0]).toMatchObject({ result: { outcomes: [saved, other] } });
  expect(isCleanRow(rows[0])).toBe(false);
});

test('closing after a settled part reports only a missing final log', () => {
  const first = done(1, saved, note);
  expect(uncoveredSkip([first])).toMatchObject(first);
  const second = { episode: { number: 2 }, reached: [], status: 'pending' } as const;
  expect(uncoveredSkip([first, { ...second, sentTo: ['anilist', 'simkl'] }])).toBeUndefined();
  expect(uncoveredSkip([first, { ...second, sentTo: ['anilist'] }])).toMatchObject(first);
  expect(uncoveredSkip([done(1, saved)])).toBeUndefined();
});

const simklSaved = { provider: 'simkl', status: 'ok' } as const;
const simklFailed = { provider: 'simkl', status: 'error', message: 'down' } as const;
const anilistFailed = { provider: 'anilist', status: 'error', message: 'down' } as const;

/** Episode 2 after each log ends, in order. `null` is a log to AniList that throws. */
function logged(...logs: (ProviderWriteOutcome[] | null)[]): LedgerRow | undefined {
  let row: LedgerRow | undefined;
  for (const outcomes of logs) {
    const { sentTo, reached: _, episode, ...end } = done(2, ...(outcomes ?? [saved]));
    const outcome: LedgerOutcome = outcomes == null ? { status: 'error', message: 'down' } : end;
    row = nextRow(nextRow(row, episode, { status: 'pending' }, sentTo), episode, outcome);
  }
  return row;
}
const withSkip = (...logs: Parameters<typeof logged>) =>
  clean([done(1, saved, note), logged(...logs)!]);

test('a tracker that an earlier log of episode 2 reached keeps the skip covered', () => {
  const first = [anilistFailed, simklSaved];
  expect(withSkip(first, [saved])).toEqual([true, true]);
  expect(withSkip(first, null, [saved])).toEqual([true, true]);
  expect(withSkip(first, [anilistFailed, simklFailed], [saved])).toEqual([true, true]);
});

test('a tracker that no log of episode 2 reached does not cover the skip', () => {
  const unmatched = { provider: 'simkl', status: 'skipped', reason: 'no match' } as const;
  expect(withSkip([simklFailed], [saved])).toEqual([false, true]);
  expect(withSkip([anilistFailed, unmatched], [saved])).toEqual([false, true]);
});
