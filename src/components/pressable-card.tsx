import type { ComponentProps } from 'react';
import { View, type ViewProps } from 'react-native';

import { PresstableScale } from '@/components/presstable';
import { cn } from '@/lib/cn';

export function PressableCard({
  className,
  ...rest
}: Omit<ComponentProps<typeof PresstableScale>, 'minScale'>) {
  return <PresstableScale className={cn('rounded-lg', className)} minScale={0.99} {...rest} />;
}

function PressableCardSurface({ className, ...rest }: ViewProps) {
  return (
    <View
      className={cn('bg-surface border border-border rounded-lg px-4 py-3', className)}
      {...rest}
    />
  );
}

PressableCard.Surface = PressableCardSurface;
