import { View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import {
  createAnimatedComponent,
  ReduceMotion,
  useAnimatedProps,
  withTiming,
} from 'react-native-reanimated';

import { useThemeColor } from '@/lib/theme-color';
import { DURATION, TIMING_EASE_IN_OUT } from '@/lib/motion';

const AnimatedCircle = createAnimatedComponent(Circle);

export function ProgressRing({
  value,
  max,
  label,
  size = 16,
}: {
  value: number;
  max: number;
  label: string;
  size?: number;
}) {
  const accent = useThemeColor('--color-accent');
  const border = useThemeColor('--color-border');
  const radius = (size - 3) / 2;
  const circumference = 2 * Math.PI * radius;
  const fraction = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  const animatedProps = useAnimatedProps(() => ({
    strokeDashoffset: withTiming(circumference * (1 - fraction), {
      duration: DURATION.toggle,
      easing: TIMING_EASE_IN_OUT,
      reduceMotion: ReduceMotion.Never,
    }),
  }));
  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="progressbar"
      aria-valuemax={max}
      aria-valuemin={0}
      aria-valuenow={Math.min(value, max)}
    >
      <Svg height={size} width={size} viewBox={`0 0 ${size} ${size}`}>
        <Circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={border}
          strokeWidth={2}
        />
        <AnimatedCircle
          animatedProps={animatedProps}
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={accent}
          strokeWidth={2}
          strokeDasharray={`${circumference} ${circumference}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </Svg>
    </View>
  );
}
