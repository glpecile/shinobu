import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { AddToListPicker } from '@/features/lists/add-to-list-picker';
import { TrackingStatusPicker } from '@/features/tracking-status/tracking-status-picker';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import type { TrackingStatus } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import { useMoreActions } from '@/features/card-actions/use-more-actions';

export function MoreActionsSheet({
  item,
  mode,
  open,
  onClose,
}: {
  item: NormalizedMediaItem;
  mode: 'more' | 'list-add';
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Sheet onClose={onClose} open={open}>
      {mode === 'more' ? (
        <MoreActions item={item} onBack={onClose} onClose={onClose} />
      ) : (
        <AddToListPicker item={item} onClose={onClose} />
      )}
    </Sheet>
  );
}

export function MoreActions({
  item,
  onBack,
  onClose,
}: {
  item: NormalizedMediaItem;
  onBack: () => void;
  onClose: () => void;
}) {
  const { list, movable } = useMoreActions(item);
  const [step, setStep] = useState<'menu' | 'list' | TrackingStatus>('menu');
  const toMenu = () => setStep('menu');
  switch (step) {
    case 'list':
      return <AddToListPicker item={item} onBack={toMenu} onClose={onClose} />;
    case 'paused':
    case 'dropped':
      return (
        <TrackingStatusPicker
          item={item}
          key={step}
          onCancel={toMenu}
          onCleanClose={onClose}
          status={step}
        />
      );
    case 'menu':
      return (
        <WriteSheet.Step key="menu">
          <WriteSheet.Header onClose={onBack}>
            <WriteSheet.Title>{item.title}</WriteSheet.Title>
          </WriteSheet.Header>
          <View className="mt-4 gap-2">
            {list && (
              <Button
                icon={<Button.Icon name="add" />}
                label="Add to list"
                onPress={() => setStep('list')}
                variant="quiet"
              />
            )}
            {movable.paused.length > 0 && (
              <Button
                icon={<Button.Icon name="pause" />}
                label="Pause tracking"
                onPress={() => setStep('paused')}
                variant="quiet"
              />
            )}
            {movable.dropped.length > 0 && (
              <Button
                icon={<Button.Icon name="close-circle-outline" />}
                label="Drop"
                onPress={() => setStep('dropped')}
                variant="quiet"
              />
            )}
          </View>
        </WriteSheet.Step>
      );
  }
}
