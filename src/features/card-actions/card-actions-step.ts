import type { LogRequest } from '@/features/log-media/log-request';
import type { WatchlistRemovalTarget } from '@/features/watchlist/find-watchlist-removal';

export type CardActionsView =
  | {
      kind:
        | 'actions'
        | 'copy-title'
        | 'watchlist-add'
        | 'list-add'
        | 'list-remove'
        | 'more'
        | 'edit-log';
    }
  | { kind: 'log'; request: LogRequest }
  | { kind: 'watchlist-remove'; removal: WatchlistRemovalTarget };

export interface CardActionsStep {
  open: boolean;
  itemId: string | undefined;
  view: CardActionsView;
}

export function syncStep(
  step: CardActionsStep,
  open: boolean,
  itemId: string | undefined,
): CardActionsStep {
  if (itemId !== step.itemId || (open && !step.open)) {
    return { open, itemId, view: { kind: 'actions' } };
  }
  return open === step.open ? step : { ...step, open };
}
