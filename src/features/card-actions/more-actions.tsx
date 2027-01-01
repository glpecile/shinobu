import { useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { Tooltip } from '@/components/tooltip';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import type { NormalizedMediaItem } from '@/types/media';
import { MoreActionsSheet } from './more-actions-sheet';
import { useMoreActions } from './use-more-actions';

export function MoreActionsCapsule({
  item,
  children,
  onOpen,
  className,
}: {
  item: NormalizedMediaItem;
  children: ReactNode;
  onOpen?: (mode: 'more' | 'list-add') => void;
  className?: string;
}) {
  const { list, tracking } = useMoreActions(item);
  const [opened, setOpened] = useState<{
    session: number;
    mode: 'more' | 'list-add';
    open: boolean;
  } | null>(null);
  const open = opened?.open ?? false;
  if (!list && !tracking && !open)
    return children == null ? null : <View className={className}>{children}</View>;
  const label = tracking ? 'More actions' : 'Add to list';
  const icon = <Button.Icon name={tracking ? 'ellipsis-horizontal' : 'add'} />;
  function openSheet() {
    haptics.selection();
    const mode = tracking ? 'more' : 'list-add';
    if (onOpen != null) {
      onOpen(mode);
      return;
    }
    setOpened({ session: (opened?.session ?? 0) + 1, mode, open: true });
  }
  const close = () => setOpened((s) => s && { ...s, open: false });
  return (
    <>
      {children == null ? (
        <View className={className}>
          <Button icon={icon} label={label} onPress={openSheet} variant="quiet" />
        </View>
      ) : (
        <View className={cn('flex-row items-start gap-2', className)}>
          <View className="flex-1">{children}</View>
          <Button.Capsule>
            <Tooltip label={label}>
              <Button icon={icon} iconOnly label={label} onPress={openSheet} variant="ghost" />
            </Tooltip>
          </Button.Capsule>
        </View>
      )}
      {opened != null && (
        <MoreActionsSheet
          item={item}
          key={opened.session}
          mode={opened.mode}
          onClose={close}
          open={open}
        />
      )}
    </>
  );
}
