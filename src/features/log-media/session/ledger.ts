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
  /** Every tracker that the logs of this episode were sent to, retries included. */
  providers: readonly ProviderId[];
};

/**
 * The ledger without the skips that a later log of the chain saves. `ahead` lists the
 * episodes the chain can still log.
 */
export function withoutSavedLater(
  ledger: readonly LedgerRow[],
  ahead: readonly CatchUpEpisode[],
): LedgerRow[] {
  const savedLater = (outcome: ProviderWriteOutcome) => {
    if (outcome.status !== 'skipped' || outcome.savedWith == null) return false;
    const isSaver = ({ season, number }: CatchUpEpisode) =>
      season == null && number === outcome.savedWith;
    const saver = ledger.find(({ episode }) => isSaver(episode));
    return saver?.providers.includes(outcome.provider) ?? ahead.some(isSaver);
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
        (outcome) => outcome.status === 'skipped' && outcome.savedWith != null,
      ),
  );
}
