import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { shareLink } from '@/components/share-button';
import { Sheet } from '@/components/sheet';
import { SheetHeader } from '@/components/sheet-header';
import { Tooltip } from '@/components/tooltip';
import { CopyTitle } from '@/features/copy-title/copy-title';
import { haptics } from '@/lib/haptics';
import { usePushRoute } from '@/lib/navigation';
import { PROVIDERS } from '@/lib/providers/registry';
import { Provider } from '@/lib/providers/types';
import { hideList } from '@/state/prefs/hidden-items';
import { useConnectedProviders } from '@/state/session';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { getSerializdUsername } from '@/state/session/serializd';
import { ProviderListLink } from './list-header';
import { canLikeList, ListLikeButton, SerializdListLikeButton } from './list-like-button';
import { listMeta, type ListSummary } from './list-summary';
import { PosterStack } from './poster-stack';

export function useListSheet() {
  const [sheet, setSheet] = useState<{ list: ListSummary; open: boolean } | null>(null);
  return {
    openList: (list: ListSummary) => {
      haptics.selection();
      setSheet({ list, open: true });
    },
    sheetProps: {
      list: sheet?.list ?? null,
      open: sheet?.open ?? false,
      onClose: () => setSheet((s) => s && { ...s, open: false }),
    },
  };
}

export function ListSheet({
  list,
  open,
  onClose,
}: {
  list: ListSummary | null;
  open: boolean;
  onClose: () => void;
}) {
  const pushRoute = usePushRoute();
  const connected = useConnectedProviders();
  const letterboxdUsername = connected.includes(Provider.Letterboxd)
    ? getLetterboxdUsername()
    : null;
  const serializdUsername = connected.includes(Provider.Serializd) ? getSerializdUsername() : null;
  return (
    <Sheet onClose={onClose} open={open && list != null}>
      {list != null && (
        <>
          <SheetHeader>
            <SheetHeader.Content>
              <SheetHeader.Eyebrow tone="muted">{`${PROVIDERS[list.provider].label} list`}</SheetHeader.Eyebrow>
              <CopyTitle className="min-h-11 justify-center" onCopied={onClose} title={list.title}>
                <SheetHeader.Title numberOfLines={0}>{list.title}</SheetHeader.Title>
              </CopyTitle>
              <SheetHeader.Subtitle>{listMeta(list)}</SheetHeader.Subtitle>
            </SheetHeader.Content>
          </SheetHeader>
          <PosterStack className="mt-5 max-w-md self-center" previews={list.previews} />
          <View className="mt-6 gap-3">
            <Button
              icon={<Button.Icon name="list-outline" />}
              label="Open list"
              onPress={() => {
                haptics.selection();
                onClose();
                pushRoute(list.href);
              }}
              variant="quiet"
            />
            <View className="flex-row items-center gap-2">
              <View className="flex-1">
                <ProviderListLink provider={list.provider} url={list.url} />
              </View>
              <Button.Capsule>
                {list.provider === Provider.Letterboxd && letterboxdUsername != null && (
                  <ListLikeButton
                    owner={list.owner}
                    size="md"
                    slug={list.slug}
                    url={list.url}
                    username={letterboxdUsername}
                    variant="ghost"
                  />
                )}
                {list.provider === Provider.Serializd &&
                  serializdUsername != null &&
                  canLikeList(serializdUsername, list.owner) && (
                    <SerializdListLikeButton
                      id={list.id}
                      size="md"
                      username={serializdUsername}
                      variant="ghost"
                    />
                  )}
                <Tooltip label="Share">
                  <Button
                    icon={<Button.Icon name="share-outline" />}
                    iconOnly
                    label="Share"
                    onPress={() => {
                      haptics.selection();
                      void shareLink(list.href);
                    }}
                    variant="ghost"
                  />
                </Tooltip>
              </Button.Capsule>
            </View>
            <Button
              icon={<Button.Icon name="eye-off-outline" />}
              label="Hide list"
              onPress={() => {
                haptics.destructive();
                hideList({ id: list.href, title: list.title });
                onClose();
              }}
              variant="quiet"
            />
          </View>
        </>
      )}
    </Sheet>
  );
}
