import type { LogRequest } from '@/features/log-media/log-request';
import type { WatchlistEntry } from '@/features/watchlist/types';
import type { ProviderFailure } from '@/state/queries/settle';
import type { ProviderId } from '@/lib/providers/types';

export interface WatchlistRemoval {
  entry: WatchlistEntry;
  errors: readonly ProviderFailure[];
  incomplete: readonly ProviderId[];
}

export type CardActionsView =
  | {
      kind: 'actions' | 'copy-title' | 'watchlist-add' | 'list-add' | 'list-remove' | 'more';
    }
  | { kind: 'log'; request: LogRequest }
  | { kind: 'watchlist-remove'; removal: WatchlistRemoval };

export interface CardActionsStep {
  open: boolean;
  itemId: string | undefined;
  view: CardActionsView;
}

export type CardActionsEvent =
  | { type: 'props'; open: boolean; itemId: string | undefined }
  | { type: 'go'; view: CardActionsView };

export function nextStep(step: CardActionsStep, event: CardActionsEvent): CardActionsStep {
  switch (event.type) {
    case 'go':
      return { ...step, view: event.view };
    case 'props':
      if (event.itemId !== step.itemId || (event.open && !step.open)) {
        return {
          open: event.open,
          itemId: event.itemId,
          view: { kind: 'actions' },
        };
      }
      return event.open === step.open ? step : { ...step, open: event.open };
  }
}
