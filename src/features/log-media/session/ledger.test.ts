import { expect, test } from 'bun:test';

import type { ProviderWriteOutcome } from '@/lib/core/log/fan-out';

import { uncoveredSkip, isCleanRow, withoutSavedLater, type LedgerRow } from './ledger';

const done = (number: number, ...outcomes: ProviderWriteOutcome[]): LedgerRow => ({
  episode: { number },
  providers: outcomes.map(({ provider }) => provider),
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
  savedWith: 2,
} as const;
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
  const second = { episode: { number: 2 }, status: 'pending' } as const;
  expect(uncoveredSkip([first, { ...second, providers: ['anilist', 'simkl'] }])).toBeUndefined();
  expect(uncoveredSkip([first, { ...second, providers: ['anilist'] }])).toMatchObject(first);
  expect(uncoveredSkip([done(1, saved)])).toBeUndefined();
});

test('a retry of episode 2 on another tracker keeps the skip covered', () => {
  const retried: LedgerRow = { ...done(2, saved), providers: ['anilist', 'simkl'] };
  expect(clean([done(1, saved, note), retried])).toEqual([true, true]);
});
