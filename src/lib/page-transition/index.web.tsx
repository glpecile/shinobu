import type { ReactNode } from 'react';
import { View } from 'react-native';

import { CSS_EASE_OUT, DURATION } from '@/lib/motion';

function enter(node: HTMLElement | null) {
  if (node == null) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  node.animate(
    [
      reduced ? { opacity: 0 } : { opacity: 0, filter: 'blur(6px)' },
      reduced ? { opacity: 1 } : { opacity: 1, filter: 'blur(0)' },
    ],
    { duration: DURATION.swap, easing: CSS_EASE_OUT },
  );
}

export function PageEnter({ children }: { children: ReactNode }) {
  return (
    <View className="flex-1" ref={enter as never}>
      {children}
    </View>
  );
}
