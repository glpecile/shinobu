import { lazySheet, preloadOnFirstInput } from '@/components/lazy-sheet';

import { useCatchUpControls, useCatchUpLog } from './state';

const load = () => import('./catch-up-log-sheet');

preloadOnFirstInput(() => import('@/features/log-media/sync-logs-sheet/sync-logs-sheet'));

const LazyCatchUpLogSheet = lazySheet(() => load().then((module) => module.CatchUpLogSheet));

export const LogRequestSheet = lazySheet(() => load().then((module) => module.LogRequestSheet));

export function CatchUpLogSheet() {
  const { session, open } = useCatchUpLog();
  const { closeCatchUp } = useCatchUpControls();
  return <LazyCatchUpLogSheet key={session?.id} onClose={closeCatchUp} open={open} />;
}
