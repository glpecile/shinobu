import { lazySheet } from '@/components/lazy-sheet';

export const MoreActionsSheet = lazySheet(() =>
  import('./more-actions-sheet').then((module) => module.MoreActionsSheet),
);
