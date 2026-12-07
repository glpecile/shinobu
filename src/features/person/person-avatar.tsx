import { useState } from 'react';
import { Text, View } from 'react-native';

import { Image } from '@/components/image';
import { Skeleton } from '@/components/skeleton';
import { cn } from '@/lib/cn';
import { initials } from '@/lib/initials';

const SIZES = {
  xs: { box: 'size-10', initials: 'text-xs' },
  sm: { box: 'size-11', initials: 'text-sm' },
  md: { box: 'size-12', initials: 'text-sm' },
  lg: { box: 'size-20', initials: 'text-lg' },
};

export function PersonAvatar({
  name,
  headshot,
  size,
  className,
}: {
  name: string;
  headshot: string;
  size: keyof typeof SIZES;
  className?: string;
}) {
  const [settled, setSettled] = useState<{ uri: string; failed: boolean } | null>(null);
  const status = settled?.uri === headshot ? settled : null;

  if (headshot === '' || status?.failed === true) {
    return (
      <View
        className={cn(
          'rounded-full bg-background border border-border items-center justify-center',
          SIZES[size].box,
          className,
        )}
      >
        <Text
          className={cn('text-muted font-sans-semibold', SIZES[size].initials)}
          numberOfLines={1}
        >
          {initials(name)}
        </Text>
      </View>
    );
  }
  return (
    <View className={cn('rounded-full bg-background overflow-hidden', SIZES[size].box, className)}>
      <Skeleton animated={status == null} className="absolute inset-0" />
      <Image
        className="size-full"
        contentFit="cover"
        onError={() => setSettled({ uri: headshot, failed: true })}
        onLoad={() => setSettled({ uri: headshot, failed: false })}
        source={{ uri: headshot }}
      />
    </View>
  );
}
