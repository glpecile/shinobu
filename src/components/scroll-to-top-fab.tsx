import type { StyleProp, ViewStyle } from 'react-native';
import { FadeIn, FadeOut, Keyframe, ReduceMotion, useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { Fab } from '@/components/fab';
import { cn } from '@/lib/cn';
import { DURATION, KEYFRAME_EASE_EXIT, KEYFRAME_EASE_OUT } from '@/lib/motion';

const SHOW_PAST = 300;
const HIDE_BELOW = 200;

/**
 * Whether a scroll offset shows the FAB, or `null` inside the 200–300 band where
 * it keeps its state. One threshold would replay the enter and exit on every
 * crossing while a slow scroll hovers near it.
 */
export function scrollToTopVisibility(offsetY: number): boolean | null {
  'worklet';
  return offsetY > SHOW_PAST ? true : offsetY < HIDE_BELOW ? false : null;
}

const FAB_RISE = 8;

const fabEntering = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.85 }, { translateY: FAB_RISE }] },
  100: {
    opacity: 1,
    transform: [{ scale: 1 }, { translateY: 0 }],
    easing: KEYFRAME_EASE_OUT,
  },
}).duration(DURATION.enter);

const fabExiting = new Keyframe({
  0: { opacity: 1, transform: [{ scale: 1 }, { translateY: 0 }] },
  100: {
    opacity: 0,
    transform: [{ scale: 0.85 }, { translateY: FAB_RISE }],
    easing: KEYFRAME_EASE_EXIT,
  },
}).duration(DURATION.exit);

const fabFadingIn = FadeIn.duration(DURATION.enter).reduceMotion(ReduceMotion.Never);
const fabFadingOut = FadeOut.duration(DURATION.exit).reduceMotion(ReduceMotion.Never);

/**
 * Pinned to the bottom-right. A stack screen passes a `style` bottom that
 * clears the safe area; a tab screen moves it above its tab bar with `className`.
 */
export function ScrollToTopFab({
  visible,
  onPress,
  className,
  style,
}: {
  visible: boolean;
  onPress: () => void;
  className?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const reduceMotion = useReducedMotion();
  if (!visible) return null;
  return (
    <AnimatedView
      className={cn('absolute bottom-6 right-6', className)}
      entering={reduceMotion ? fabFadingIn : fabEntering}
      exiting={reduceMotion ? fabFadingOut : fabExiting}
      style={style}
    >
      <Fab icon="arrow-up" label="Scroll to top" onPress={onPress} />
    </AnimatedView>
  );
}
