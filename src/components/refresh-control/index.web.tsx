import { type ComponentProps, type ComponentRef, useRef, useTransition } from 'react';
import { View } from 'react-native';
import type { RefreshControl as GestureRefreshControl } from 'react-native-gesture-handler';
import { useReducedMotion } from 'react-native-reanimated';

import { setTabRefreshing, useTabDoubleTap } from '@/lib/navigation/tab-double-tap';

type RefreshControlProps = Omit<
  ComponentProps<typeof GestureRefreshControl>,
  'onRefresh' | 'refreshing'
> & {
  onRefresh: () => Promise<unknown>;
  /** Pressing this tab again in the web nav scrolls to the top and runs the same refresh; the nav item shows a spinner. */
  tab?: string;
};

export function RefreshControl({ onRefresh, tab, children, style }: RefreshControlProps) {
  const [refreshing, startRefresh] = useTransition();
  const reduceMotion = useReducedMotion();
  const ref = useRef<ComponentRef<typeof View>>(null);
  function refresh() {
    const node = ref.current as unknown as HTMLElement | null;
    const wrapsScroller = children != null;
    const scroller = wrapsScroller ? node?.lastElementChild : node?.parentElement;
    scroller?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    if (refreshing || tab == null) return;
    startRefresh(async () => {
      setTabRefreshing(tab, true);
      // Swallowed here: a rejected async transition would reach the error boundary.
      await onRefresh().catch(() => undefined);
      setTabRefreshing(tab, false);
    });
  }
  useTabDoubleTap(tab, refresh);
  return (
    <View ref={ref} style={style}>
      {children}
    </View>
  );
}
