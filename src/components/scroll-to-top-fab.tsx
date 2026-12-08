import { useState } from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import {
  Keyframe,
  useAnimatedReaction,
  useReducedMotion,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedView } from '@/components/animated-view';
import { Fab } from '@/components/fab';
import { cn } from '@/lib/cn';
import { DURATION, fadeIn, fadeOut, KEYFRAME_EASE_EXIT, KEYFRAME_EASE_OUT } from '@/lib/motion';

const SHOW_PAST = 300;
const HIDE_BELOW = 200;

/**
 * Whether a scroll offset shows the FAB, or `null` inside the 200–300 band where
 * it keeps its state. One threshold would replay the enter and exit on every
 * crossing while a slow scroll hovers near it.
 */
function scrollToTopVisibility(offsetY: number): boolean | null {
  'worklet';
  return offsetY > SHOW_PAST ? true : offsetY < HIDE_BELOW ? false : null;
}

const FAB_RISE = 8;
const FAB_HIDDEN_SCALE = 0.95;

const fabEntering = new Keyframe({
  0: { opacity: 0, transform: [{ scale: FAB_HIDDEN_SCALE }, { translateY: FAB_RISE }] },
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
    transform: [{ scale: FAB_HIDDEN_SCALE }, { translateY: FAB_RISE }],
    easing: KEYFRAME_EASE_EXIT,
  },
}).duration(DURATION.exit);

const fabFadingIn = fadeIn(DURATION.enter);
const fabFadingOut = fadeOut(DURATION.exit);

/**
 * Pinned to the bottom-right. A stack screen passes a `style` bottom that
 * clears the safe area; a tab screen moves it above its tab bar with `className`.
 */
export function ScrollToTopFab({
  scrollY,
  onPress,
  className,
  style,
}: {
  scrollY: SharedValue<number>;
  onPress: () => void;
  className?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const [visible, setVisible] = useState(false);
  useAnimatedReaction(
    () => scrollToTopVisibility(scrollY.get()),
    (next, previous) => {
      if (next != null && next !== previous) scheduleOnRN(setVisible, next);
    },
  );
  // Reanimated web pins custom-Keyframe rects, so web only fades.
  const fadeOnly = useReducedMotion() || process.env.EXPO_OS === 'web';
  if (!visible) return null;
  return (
    <AnimatedView
      className={cn('absolute bottom-6 right-6', className)}
      entering={fadeOnly ? fabFadingIn : fabEntering}
      exiting={fadeOnly ? fabFadingOut : fabExiting}
      style={style}
    >
      <Fab icon="arrow-up" label="Scroll to top" onPress={onPress} />
    </AnimatedView>
  );
}
