import { useRef, useState } from 'react';
import type { PointerEvent } from 'react-native';

// iOS Safari follows a tap with an emulated mouse event.
const AFTER_TOUCH_MS = 50;

const NO_HOVER_PROPS: {
  onPointerMove?: (event: PointerEvent) => void;
  onPointerUp?: (event: PointerEvent) => void;
  onPointerLeave?: () => void;
} = {};

/**
 * Web hover for a card that reveals chrome. Spread `hoverProps` on a wrapper that
 * does not move. Pass `key` when a recycled cell must drop hover on a new item.
 */
export function usePointerHover(key: string | true = true) {
  const [hoveredKey, setHoveredKey] = useState<string | true | null>(null);
  const lastTouch = useRef(0);
  if (process.env.EXPO_OS !== 'web') {
    return { hovered: false, hoverProps: NO_HOVER_PROPS };
  }
  return {
    hovered: hoveredKey === key,
    hoverProps: {
      onPointerMove: (event: PointerEvent) => {
        if (event.nativeEvent.pointerType !== 'mouse') return;
        if (Date.now() - lastTouch.current < AFTER_TOUCH_MS) return;
        setHoveredKey(key);
      },
      onPointerUp: (event: PointerEvent) => {
        if (event.nativeEvent.pointerType === 'touch') lastTouch.current = Date.now();
      },
      onPointerLeave: () => setHoveredKey(null),
    },
  };
}
