import type { LogMediaResult, ProviderWriteOutcome } from '@/lib/core/log/fan-out';
import type { ProviderId } from '@/lib/providers/types';
import { isCleanWriteReport } from '@/features/write-sheet/is-clean-report';

import type { CatchUpEpisode } from './queue';

export type LedgerOutcome =
  | { status: 'pending' }
  | { status: 'done'; result: LogMediaResult }
  | { status: 'error'; message: string };

export type LedgerRow = LedgerOutcome & {
  episode: CatchUpEpisode;
  /** The trackers that the last log of this episode was sent to. */
  sentTo: readonly ProviderId[];
  /** The trackers that an earlier log of this episode reached. */
  reached: readonly ProviderId[];
};

function reachedBy(row: LedgerRow): ProviderId[] {
  const outcomes = row.status === 'done' ? row.result.outcomes : [];
  const landed = outcomes.filter(
    (outcome) =>
      outcome.status === 'ok' ||
      outcome.status === 'queued' ||
      (outcome.status === 'skipped' && outcome.reason == null),
  );
  return [...new Set([...row.reached, ...landed.map(({ provider }) => provider)])];
}

/** The row that replaces `previous`. Pass `sentTo` when a new log starts, not when it ends. */
export function nextRow(
  previous: LedgerRow | undefined,
  episode: CatchUpEpisode,
  outcome: LedgerOutcome,
  sentTo?: readonly ProviderId[],
): LedgerRow {
  if (sentTo != null)
    return { episode, sentTo, reached: previous == null ? [] : reachedBy(previous), ...outcome };
  return {
    episode,
    sentTo: previous?.sentTo ?? [],
    reached: previous?.reached ?? [],
    ...outcome,
  };
}

/**
 * The ledger without the skips that a later log of the chain saves. `ahead` lists the
 * episodes the chain can still log.
 */
export function withoutSavedLater(
  ledger: readonly LedgerRow[],
  ahead: readonly CatchUpEpisode[],
): LedgerRow[] {
  const savedLater = (outcome: ProviderWriteOutcome) => {
    if (outcome.status !== 'skipped' || outcome.unfinished == null) return false;
    const last = outcome.unfinished.anilist.at(-1);
    const isSaver = ({ season, number }: CatchUpEpisode) => season == null && number === last;
    const saver = ledger.find(({ episode }) => isSaver(episode));
    if (saver == null) return ahead.some(isSaver);
    return [...saver.sentTo, ...saver.reached].includes(outcome.provider);
  };
  return ledger.map((row) =>
    row.status === 'done'
      ? {
          ...row,
          result: {
            ...row.result,
            outcomes: row.result.outcomes.filter((outcome) => !savedLater(outcome)),
          },
        }
      : row,
  );
}

/** Whether a row from `withoutSavedLater` has nothing to report. */
export function isCleanRow(row: LedgerRow): boolean {
  return (
    row.status === 'done' && (row.result.outcomes.length === 0 || isCleanWriteReport(row.result))
  );
}

export function uncoveredSkip(rows: readonly LedgerRow[]) {
  return withoutSavedLater(rows, []).find(
    (row) =>
      row.status === 'done' &&
      row.result.outcomes.some(
        (outcome) => outcome.status === 'skipped' && outcome.unfinished != null,
      ),
  );
}
