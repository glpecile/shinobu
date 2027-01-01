import { useCanAddToList } from '@/features/lists/can-add-to-list';
import { useTrackingState } from '@/features/tracking-status/use-tracking-state';
import { useWriteTargetsSplit } from '@/features/watchlist-media/targets';
import type { NormalizedMediaItem } from '@/types/media';

export function useMoreActions(item: NormalizedMediaItem) {
  const list = useCanAddToList(item);
  const targets = useWriteTargetsSplit(item, 'tracking');
  const { movable } = useTrackingState(targets.item, targets.writable);
  return { list, movable, tracking: movable.paused.length > 0 || movable.dropped.length > 0 };
}
