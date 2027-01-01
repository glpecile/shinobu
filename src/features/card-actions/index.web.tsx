import { lazySheet } from '@/components/lazy-sheet';

export const CardActionsSheet = lazySheet(() =>
  import('./card-actions-sheet').then((module) => module.CardActionsSheet),
);
