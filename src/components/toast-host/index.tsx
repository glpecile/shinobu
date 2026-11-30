import { useColorScheme } from 'react-native';
import { FadeIn, FadeOut, Keyframe, ReduceMotion, useReducedMotion } from 'react-native-reanimated';
import { Toaster } from 'sonner-native';

import { DURATION, KEYFRAME_EASE_OUT } from '@/lib/motion';

const ENTER = new Keyframe({
  0: { opacity: 0, transform: [{ translateY: -16 }, { scale: 0.97 }] },
  100: {
    opacity: 1,
    transform: [{ translateY: 0 }, { scale: 1 }],
    easing: KEYFRAME_EASE_OUT,
  },
}).duration(DURATION.enter);
const EXIT = new Keyframe({
  0: { opacity: 1, transform: [{ translateY: 0 }, { scale: 1 }] },
  100: {
    opacity: 0,
    transform: [{ translateY: -16 }, { scale: 0.97 }],
    easing: KEYFRAME_EASE_OUT,
  },
}).duration(DURATION.exit);
const FADE = {
  enter: FadeIn.duration(DURATION.enter).reduceMotion(ReduceMotion.Never),
  exit: FadeOut.duration(DURATION.exit).reduceMotion(ReduceMotion.Never),
};

/** Must be mounted inside `GestureHandlerRootView` for `sonner-native` dismiss gestures. */
export function ToastHost() {
  const colorScheme = useColorScheme();
  const reduceMotion = useReducedMotion();
  const theme = colorScheme === 'dark' || colorScheme === 'light' ? colorScheme : 'system';
  return (
    <Toaster
      theme={theme}
      animation={reduceMotion ? FADE : { enter: ENTER, exit: EXIT }}
      pauseWhenPageIsHidden
    />
  );
}
