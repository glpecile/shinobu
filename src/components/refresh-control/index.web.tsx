import { type ComponentProps, type ComponentRef, useRef, useTransition } from 'react';
import { View } from 'react-native';
import type { RefreshControl as GestureRefreshControl } from 'react-native-gesture-handler';
import { useSharedValue } from 'react-native-reanimated';

import { useTabDoubleTap } from '@/lib/navigation/tab-double-tap';

import { MARK_BOX, PULL_TRIGGER, RefreshMark } from './refresh-mark';

type RefreshControlProps = Omit<
  ComponentProps<typeof GestureRefreshControl>,
  'onRefresh' | 'refreshing'
> & {
  onRefresh: () => Promise<unknown>;
  /** Pressing this tab again in the web nav scrolls to the top and runs the same refresh. */
  tab?: string;
};

/** RNW clones this around its ScrollView, so the scroller is the last child. */
export function RefreshControl({ onRefresh, tab, children, style }: RefreshControlProps) {
  const [refreshing, startRefresh] = useTransition();
  const fullPull = useSharedValue(PULL_TRIGGER);
  const ref = useRef<ComponentRef<typeof View>>(null);
  function refresh() {
    (ref.current as unknown as HTMLElement | null)?.lastElementChild?.scrollTo({
      top: 0,
      behavior: 'smooth',
    });
    // Swallowed here: a rejected async transition would reach the error boundary.
    startRefresh(async () => {
      await onRefresh().catch(() => undefined);
    });
  }
  useTabDoubleTap(tab, refresh);
  return (
    <View ref={ref} style={style}>
      {refreshing && (
        <View className="items-center justify-center" style={{ height: MARK_BOX }}>
          <RefreshMark gap={fullPull} refreshing />
        </View>
      )}
      {children}
    </View>
  );
}
