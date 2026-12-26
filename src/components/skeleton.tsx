import { useState } from 'react';
import { Easing, useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { cn } from '@/lib/cn';
import { useHydrated } from '@/lib/hydrated';
import { DURATION } from '@/lib/motion';

const pulse = {
  '0%': { opacity: 0.5 },
  '50%': { opacity: 1 },
  '100%': { opacity: 0.5 },
};

const easeInOut = Easing.bezierFn(0.42, 0, 0.58, 1);

function initialOpacity(elapsed: number) {
  const progress = elapsed / DURATION.pulse;
  return 0.5 + 0.5 * easeInOut(1 - Math.abs(2 * progress - 1));
}

/** Phase offset in ms for the `index`-th block of a group. */
export function staggerDelay(index: number): number {
  return (index % 5) * 80;
}

/** `delay` is in ms (from `staggerDelay`). */
export function Skeleton({
  className,
  delay = 0,
  animated = true,
}: {
  className?: string;
  delay?: number;
  animated?: boolean;
}) {
  const hydrated = useHydrated();
  const reduceMotion = useReducedMotion();
  const [phase] = useState(() => performance.now() % DURATION.pulse);

  if (!hydrated || reduceMotion || !animated) {
    return <AnimatedView className={cn('bg-muted/20', className)} style={{ opacity: 0.75 }} />;
  }

  const elapsed = (((phase - delay) % DURATION.pulse) + DURATION.pulse) % DURATION.pulse;

  return (
    <AnimatedView
      className={cn('bg-muted/20', className)}
      style={{
        opacity: initialOpacity(elapsed),
        animationName: pulse,
        animationDuration: `${DURATION.pulse}ms`,
        animationDelay: `${-elapsed}ms`,
        animationIterationCount: 'infinite',
        animationTimingFunction: 'ease-in-out',
      }}
    />
  );
}
