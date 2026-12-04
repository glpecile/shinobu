import { type ComponentProps, type ComponentRef, useRef, useTransition } from 'react';
import { View } from 'react-native';
import type { RefreshControl as GestureRefreshControl } from 'react-native-gesture-handler';
import { useReducedMotion, useSharedValue } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { DURATION, EASE_OUT } from '@/lib/motion';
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

export function RefreshControl({ onRefresh, tab, children, style }: RefreshControlProps) {
  const [refreshing, startRefresh] = useTransition();
  const reduceMotion = useReducedMotion();
  const fullPull = useSharedValue(PULL_TRIGGER);
  const ref = useRef<ComponentRef<typeof View>>(null);
  function refresh() {
    const node = ref.current as unknown as HTMLElement | null;
    const wrapsScroller = children != null;
    const scroller = wrapsScroller ? node?.lastElementChild : node?.parentElement;
    scroller?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    if (refreshing) return;
    // Swallowed here: a rejected async transition would reach the error boundary.
    startRefresh(async () => {
      await onRefresh().catch(() => undefined);
    });
  }
  useTabDoubleTap(tab, refresh);
  return (
    <View ref={ref} style={style}>
      <AnimatedView
        aria-busy={refreshing}
        aria-hidden={!refreshing}
        aria-label="Refreshing"
        className="items-center justify-center overflow-hidden"
        role="progressbar"
        style={{
          height: refreshing ? MARK_BOX : 0,
          transitionDuration: reduceMotion ? 0 : DURATION.toggle,
          transitionProperty: 'height',
          transitionTimingFunction: EASE_OUT,
        }}
      >
        {refreshing && <RefreshMark gap={fullPull} refreshing />}
      </AnimatedView>
      {children}
    </View>
  );
}
