import { describe, expect, test } from 'bun:test';

import type { LogRequest } from '@/features/log-media/log-request';

import { type CardActionsStep, nextStep, type WatchlistRemoval } from './card-actions-step';

const request = {
  title: 'Log',
  description: '',
  item: { id: 'a' },
} as LogRequest;
const removal = {
  entry: { item: { id: 'a' } },
  errors: [],
  incomplete: [],
} as unknown as WatchlistRemoval;
const closed: CardActionsStep = {
  open: false,
  itemId: 'a',
  view: { kind: 'actions' },
};

describe('nextStep', () => {
  test('opening resets to the actions view', () => {
    const left: CardActionsStep = {
      open: false,
      itemId: 'a',
      view: { kind: 'log', request },
    };
    expect(nextStep(left, { type: 'props', open: true, itemId: 'a' }).view).toEqual({
      kind: 'actions',
    });
  });

  test('closing keeps the view and its payload', () => {
    const open: CardActionsStep = {
      open: true,
      itemId: 'a',
      view: { kind: 'watchlist-remove', removal },
    };
    const next = nextStep(open, { type: 'props', open: false, itemId: 'a' });
    expect(next).toEqual({ ...open, open: false });
    expect(next.view.kind === 'watchlist-remove' && next.view.removal).toBe(removal);
  });

  test('a new item resets to the actions view', () => {
    const open: CardActionsStep = {
      open: true,
      itemId: 'a',
      view: { kind: 'more' },
    };
    expect(nextStep(open, { type: 'props', open: true, itemId: 'b' })).toEqual({
      open: true,
      itemId: 'b',
      view: { kind: 'actions' },
    });
  });

  test('an unchanged sync returns the same state', () => {
    expect(nextStep(closed, { type: 'props', open: false, itemId: 'a' })).toBe(closed);
  });

  test('go(log) carries the request', () => {
    const next = nextStep(
      { ...closed, open: true },
      { type: 'go', view: { kind: 'log', request } },
    );
    expect(next.view.kind === 'log' && next.view.request).toBe(request);
  });
});
