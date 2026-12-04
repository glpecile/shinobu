import { onlineManager } from '@tanstack/react-query';
import { type ComponentProps, type ComponentRef, useRef } from 'react';
import { View } from 'react-native';
import type { RefreshControl as GestureRefreshControl } from 'react-native-gesture-handler';
import { useReducedMotion } from 'react-native-reanimated';

import { runTabRefresh, useTabDoubleTap } from '@/lib/navigation/tab-double-tap';

type RefreshControlProps = Omit<
  ComponentProps<typeof GestureRefreshControl>,
  'onRefresh' | 'refreshing'
> & {
  onRefresh: () => Promise<unknown>;
  /** Pressing this tab again in the web nav scrolls to the top and runs the same refresh; the nav item shows a spinner. */
  tab?: string;
};

export function RefreshControl({ onRefresh, tab, children, style }: RefreshControlProps) {
  const reduceMotion = useReducedMotion();
  const ref = useRef<ComponentRef<typeof View>>(null);
  function refresh() {
    const node = ref.current as unknown as HTMLElement | null;
    const wrapsScroller = children != null;
    const scroller = wrapsScroller ? node?.lastElementChild : node?.parentElement;
    scroller?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    if (tab != null && onlineManager.isOnline()) void runTabRefresh(tab, onRefresh);
  }
  useTabDoubleTap(tab, refresh);
  return (
    <View ref={ref} style={style}>
      {children}
    </View>
  );
}
