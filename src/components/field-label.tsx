import type { ReactNode } from 'react';
import { Text } from 'react-native';

import { cn } from '@/lib/cn';

/** With `onPress`, focuses or toggles its control, like a web `<label>`. The control carries the label for screen readers. */
export function FieldLabel({
  className,
  onPress,
  children,
}: {
  className?: string;
  onPress?: () => void;
  children: ReactNode;
}) {
  return (
    <Text
      accessible={onPress == null ? undefined : false}
      className={cn('text-foreground font-sans-semibold text-sm', className)}
      onPress={onPress}
    >
      {children}
    </Text>
  );
}
