import { describe, expect, test } from 'bun:test';

import type { LogRequest } from '@/features/log-media/log-request';
import type { WatchlistRemovalTarget } from '@/features/watchlist/find-watchlist-removal';

import { type CardActionsStep, syncStep } from './card-actions-step';

const request = {
  title: 'Log',
  description: '',
  item: { id: 'a' },
} as LogRequest;
const removal = {
  entry: { item: { id: 'a' } },
  errors: [],
  incomplete: [],
} as unknown as WatchlistRemovalTarget;
const closed: CardActionsStep = {
  open: false,
  itemId: 'a',
  view: { kind: 'actions' },
};

describe('syncStep', () => {
  test('opening or a new item resets to actions; closing keeps the view; no change is a no-op', () => {
    const left: CardActionsStep = { open: false, itemId: 'a', view: { kind: 'log', request } };
    expect(syncStep(left, true, 'a').view).toEqual({ kind: 'actions' });

    const removing: CardActionsStep = {
      open: true,
      itemId: 'a',
      view: { kind: 'watchlist-remove', removal },
    };
    const next = syncStep(removing, false, 'a');
    expect(next).toEqual({ ...removing, open: false });
    expect(next.view.kind === 'watchlist-remove' && next.view.removal).toBe(removal);

    const more: CardActionsStep = { open: true, itemId: 'a', view: { kind: 'more' } };
    expect(syncStep(more, true, 'b')).toEqual({
      open: true,
      itemId: 'b',
      view: { kind: 'actions' },
    });

    expect(syncStep(closed, false, 'a')).toBe(closed);
  });
});
