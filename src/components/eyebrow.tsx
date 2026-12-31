import type { ReactNode } from 'react';
import { Text, type TextProps } from 'react-native';

import { cn } from '@/lib/cn';

export function Eyebrow({
  tone = 'muted',
  className,
  nativeID,
  numberOfLines,
  role,
  children,
}: {
  tone?: 'muted' | 'accent';
  className?: string;
  nativeID?: string;
  numberOfLines?: number;
  role?: TextProps['role'];
  children: ReactNode;
}) {
  return (
    <Text
      className={cn(
        'font-sans-semibold text-xs uppercase tracking-wider',
        tone === 'accent' ? 'text-accent-text' : 'text-muted',
        className,
      )}
      nativeID={nativeID}
      numberOfLines={numberOfLines}
      role={role}
    >
      {children}
    </Text>
  );
}
