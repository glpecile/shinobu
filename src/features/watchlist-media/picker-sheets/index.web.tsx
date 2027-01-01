import { lazySheet } from '@/components/lazy-sheet';

const load = () => import('@/features/watchlist-media/watchlist-picker-sheet');

export const WatchlistAddPickerSheet = lazySheet(() =>
  load().then((module) => module.WatchlistAddPickerSheet),
);

export const WatchlistRemovePickerSheet = lazySheet(() =>
  load().then((module) => module.WatchlistRemovePickerSheet),
);
