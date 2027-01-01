import { lazySheet } from '@/components/lazy-sheet';

export const SyncLogsSheet = lazySheet(() =>
  import('./sync-logs-sheet').then((module) => module.SyncLogsSheet),
);
