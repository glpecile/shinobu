import { createAnimatedPressable, PressableOpacity } from 'pressto';
import type {
  ComponentProps,
  KeyboardEventHandler,
  MouseEventHandler,
  PointerEventHandler,
} from 'react';
import { interpolate, useReducedMotion } from 'react-native-reanimated';

import { DURATION, KEYFRAME_EASE_OUT } from '@/lib/motion';
import { withUniwind } from '@/lib/with-uniwind';

import { longPressAction, usePressHandler, type PressBehaviorProps } from './press-behavior';

export { longPressAction, type PressBehavior } from './press-behavior';

// `withUniwind` is required because Uniwind drops `className` on raw third-party components
// on native.

const PRESS_ANIMATION = { duration: DURATION.enter, easing: KEYFRAME_EASE_OUT };
const LONG_PRESS_DELAY: object = { delayLongPress: 500 };

const PressableScale = createAnimatedPressable<{ minScale?: number; reduceMotion?: boolean }>(
  (progress, { config, metadata }) => {
    'worklet';
    if (metadata?.reduceMotion) {
      return { opacity: interpolate(progress, [0, 1], [1, config.activeOpacity]) };
    }
    return {
      transform: [
        {
          scale: interpolate(
            progress,
            [0, 1],
            [config.baseScale, metadata?.minScale ?? config.minScale],
          ),
        },
      ],
    };
  },
);
const UniwindPressableScale = withUniwind(PressableScale);
const UniwindPressableOpacity = withUniwind(PressableOpacity);

export function PresstableScale({
  minScale,
  onPress,
  onLongPress,
  focusable: _focusable,
  onKeyDownCapture: _onKeyDownCapture,
  onPointerDown: _onPointerDown,
  pressBehavior = 'prevent-repeat',
  ...rest
}: Omit<ComponentProps<typeof UniwindPressableScale>, 'metadata'> &
  PressBehaviorProps & {
    minScale?: number;
    /** Web only: `false` takes it out of the tab order. */
    focusable?: boolean;
    /** Web-only DOM handler. */
    onKeyDownCapture?: KeyboardEventHandler<HTMLElement>;
    /** Web-only DOM handler. */
    onPointerDown?: PointerEventHandler<HTMLElement>;
  }) {
  const handlePress = usePressHandler(onPress, pressBehavior);
  const reduceMotion = useReducedMotion();
  return (
    <UniwindPressableScale
      animationConfig={PRESS_ANIMATION}
      animationType="timing"
      shouldCancelWhenOutside
      {...LONG_PRESS_DELAY}
      // pressto sets no role.
      accessibilityRole="button"
      {...longPressAction(onLongPress)}
      {...rest}
      onLongPress={onLongPress}
      metadata={{ minScale, reduceMotion }}
      onPress={handlePress}
    />
  );
}

export function PresstableOpacity({
  onPress,
  onLongPress,
  onMouseDown: _onMouseDown,
  focusable: _focusable,
  pressBehavior = 'prevent-repeat',
  ...rest
}: ComponentProps<typeof UniwindPressableOpacity> &
  PressBehaviorProps & {
    /** Web-only DOM handler, typed here because callers type-check against this file. */
    onMouseDown?: MouseEventHandler<HTMLElement>;
    /** Web only: `false` takes it out of the tab order. */
    focusable?: boolean;
  }) {
  const handlePress = usePressHandler(onPress, pressBehavior);
  return (
    <UniwindPressableOpacity
      animationConfig={PRESS_ANIMATION}
      animationType="timing"
      shouldCancelWhenOutside
      {...LONG_PRESS_DELAY}
      // pressto sets no role.
      accessibilityRole="button"
      {...longPressAction(onLongPress)}
      {...rest}
      onLongPress={onLongPress}
      onPress={handlePress}
    />
  );
}
