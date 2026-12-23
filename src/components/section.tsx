import type { ReactNode } from 'react';
import { Text, View } from 'react-native';

import { cn } from '@/lib/cn';

export function Section({ className, children }: { className?: string; children: ReactNode }) {
  return <View className={cn('mt-8', className)}>{children}</View>;
}

function SectionHeader({ children }: { children: ReactNode }) {
  return <View className="flex-row flex-wrap items-baseline gap-x-2 mb-4">{children}</View>;
}

function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <Text
      aria-level={2}
      className="font-display text-xl text-foreground web:text-balance"
      role="heading"
    >
      {children}
    </Text>
  );
}

function SectionCount({ children }: { children: ReactNode }) {
  return <Text className="text-muted font-sans text-xs tabular-nums">{children}</Text>;
}

Section.Header = SectionHeader;
Section.Title = SectionTitle;
Section.Count = SectionCount;
