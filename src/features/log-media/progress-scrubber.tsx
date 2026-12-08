import { useState } from 'react';
import { View } from 'react-native';
import {
  GestureDetector,
  useCompetingGestures,
  usePanGesture,
  useTapGesture,
} from 'react-native-gesture-handler';
import { useAnimatedStyle, useDerivedValue, useSharedValue } from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedView } from '@/components/animated-view';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import { pageAt, percentRead, stepPage } from './reading-share';

const MARKS = [25, 50, 75];
const SNAP = 2;

export function ProgressScrubber({
  page,
  total,
  onChange,
  onStep,
  disabled,
}: {
  page: number;
  total: number;
  onChange: (page: number) => void;
  onStep: (by: 1 | -1) => void;
  disabled: boolean;
}) {
  const track = useSharedValue({ x: 0, width: 0 });
  const snapped = useSharedValue<number | null>(null);
  // The page this gesture last sent.
  const sent = useSharedValue<number | null>(null);
  const share = (page / total) * 100;
  const percent = percentRead(page, total);
  const at = useSharedValue(share);
  const drag = useSharedValue(0);
  const [settledDrag, setSettledDrag] = useState(0);
  const shown = useDerivedValue(() => (drag.get() === settledDrag ? share : at.get()));
  const fillStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: `${shown.get() - 100}%` }],
  }));
  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: `${shown.get()}%` }],
  }));

  function seek(x: number) {
    'worklet';
    const { x: left, width } = track.get();
    if (width === 0) return;
    const place = Math.min(100, Math.max(0, ((x - left) / width) * 100));
    const mark = [0, ...MARKS, 100].find((m) => Math.abs(place - m) < SNAP) ?? null;
    if (mark != null && mark !== snapped.get()) scheduleOnRN(haptics.selection);
    snapped.set(mark);
    const next = pageAt(mark ?? place, total);
    if (next === sent.get()) return;
    sent.set(next);
    at.set((next / total) * 100);
    scheduleOnRN(onChange, next);
  }

  function jump(by: number) {
    onChange(stepPage(page, total, by, false));
  }

  const tap = useTapGesture({
    enabled: !disabled,
    onActivate: (event) => {
      seek(event.x);
      sent.set(null);
      snapped.set(null);
    },
  });
  const pan = usePanGesture({
    enabled: !disabled,
    activeOffsetX: [-8, 8],
    failOffsetY: [-8, 8],
    onActivate: (event) => {
      drag.set(drag.get() + 1);
      seek(event.x);
    },
    onUpdate: (event) => seek(event.x),
    onFinalize: () => {
      snapped.set(null);
      sent.set(null);
      scheduleOnRN(setSettledDrag, drag.get());
    },
  });
  const gesture = useCompetingGestures(pan, tap);

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessible
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        accessibilityLabel="Progress"
        accessibilityRole="adjustable"
        accessibilityState={{ disabled }}
        accessibilityValue={{
          min: 0,
          max: 100,
          now: percent,
          text: `${percent}%, page ${page} of ${total}`,
        }}
        // Padded past the track by half the thumb, so the thumb at either end
        // sits inside the hit area. A child outside its parent gets no touches.
        className="-mx-3 h-11 px-3"
        focusable={!disabled}
        onAccessibilityAction={(event) => {
          if (!disabled) onStep(event.nativeEvent.actionName === 'increment' ? 1 : -1);
        }}
        onKeyDown={(event) => {
          if (disabled) return;
          const { key, shiftKey } = event.nativeEvent;
          switch (key) {
            case 'ArrowRight':
            case 'ArrowUp':
              if (shiftKey) jump(10);
              else onStep(1);
              break;
            case 'ArrowLeft':
            case 'ArrowDown':
              if (shiftKey) jump(-10);
              else onStep(-1);
              break;
            case 'PageUp':
              jump(10);
              break;
            case 'PageDown':
              jump(-10);
              break;
            case 'Home':
              onChange(0);
              break;
            case 'End':
              onChange(total);
              break;
            default:
              return;
          }
          event.preventDefault();
        }}
      >
        <View
          className="flex-1 justify-center"
          onLayout={(event) => {
            const { x, width } = event.nativeEvent.layout;
            track.set({ x, width });
          }}
        >
          <View className="h-1.5 rounded-full bg-border overflow-hidden">
            <AnimatedView
              className={cn('size-full', page >= total ? 'bg-success' : 'bg-foreground')}
              style={fillStyle}
            />
          </View>
          {MARKS.map((mark) => (
            <View
              key={mark}
              className="absolute h-2 w-0.5 -ml-px bg-surface"
              style={{ left: `${mark}%` }}
            />
          ))}
          <AnimatedView
            className="absolute inset-0 justify-center"
            style={[{ pointerEvents: 'none' }, thumbStyle]}
          >
            <View className="size-6 -ml-3 rounded-full bg-foreground shadow-md" />
          </AnimatedView>
        </View>
      </View>
    </GestureDetector>
  );
}
