import { useNavigation, useRouter } from 'expo-router';
import { useState } from 'react';
import { useWindowDimensions } from '@/lib/window-dimensions';

import { Button } from '@/components/button';
import { Sheet } from '@/components/sheet';
import { Tooltip } from '@/components/tooltip';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import { haptics } from '@/lib/haptics';
import { openExternalUrl } from '@/lib/open-external-url';
import { PROVIDERS } from '@/lib/providers/registry';
import { Provider } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { toast } from '@/lib/toast';
import { useDeleteList, type ListDeleteTarget } from '@/state/queries/list-membership';
import { ToolbarIcon } from './list-header';

const DESTINATIONS = {
  [Provider.Hardcover]: {
    kept: 'Its books stay in your library.',
    lists: () => routes.hardcoverLists('created'),
  },
  [Provider.Serializd]: {
    kept: 'Your logs of its shows stay.',
    lists: () => routes.serializdLists('created'),
  },
};

function DeleteConfirm({
  mutation,
  target,
  isFocused,
  onCancel,
  onError,
}: {
  mutation: ReturnType<typeof useDeleteList>;
  target: ListDeleteTarget;
  isFocused: () => boolean;
  onCancel: () => void;
  onError: () => void;
}) {
  const router = useRouter();
  const { title, url } = target;
  const { label } = PROVIDERS[target.provider];
  const { kept, lists } = DESTINATIONS[target.provider];
  function confirm() {
    haptics.destructive();
    mutation.mutateAsync().then(
      () => {
        toast.success('List deleted', title);
        onCancel();
        if (!isFocused()) return;
        if (router.canGoBack()) router.back();
        else router.replace(lists());
      },
      () => {
        haptics.error();
        onError();
        if (!isFocused())
          toast.error('Couldn’t delete the list', `“${title}” may still be on ${label}.`);
      },
    );
  }
  return (
    <WriteSheet.Step>
      <WriteSheet.Header>
        <WriteSheet.Title>Delete list?</WriteSheet.Title>
      </WriteSheet.Header>
      <WriteSheet.Description>{`This deletes “${title}” on ${label} for good. ${kept}`}</WriteSheet.Description>
      {mutation.isError && <WriteSheet.Error>{mutation.error.message}</WriteSheet.Error>}
      <WriteSheet.Actions>
        <Button
          icon={<Button.Icon name="trash-outline" />}
          label={mutation.isError ? 'Try again' : 'Delete list'}
          loading={mutation.isPending}
          loadingLabel="Deleting…"
          onPress={confirm}
        />
        {mutation.isError && (
          <Button
            icon={<Button.Icon name="open-outline" />}
            label={`Open on ${label}`}
            onPress={() => void openExternalUrl(url)}
            variant="quiet"
          />
        )}
        <Button
          disabled={mutation.isPending}
          icon={<Button.Icon name="close" />}
          label="Cancel"
          onPress={onCancel}
          variant="quiet"
        />
      </WriteSheet.Actions>
    </WriteSheet.Step>
  );
}

/**
 * Confirms deletion after dismissal and reopens the sheet on failure.
 */
export function DeleteList({ target }: { target: ListDeleteTarget }) {
  const [open, setOpen] = useState(false);
  const navigation = useNavigation();
  const mutation = useDeleteList(target);
  function openSheet() {
    if (mutation.isError) mutation.reset();
    setOpen(true);
  }
  const compact = useWindowDimensions().width < 640;
  return (
    <>
      {compact ? (
        <ToolbarIcon>
          <Tooltip label="Delete list">
            <Button
              icon={<Button.Icon name="trash-outline" />}
              iconOnly
              label="Delete list"
              onPress={openSheet}
              size="sm"
              variant="quiet"
            />
          </Tooltip>
        </ToolbarIcon>
      ) : (
        <Button
          icon={<Button.Icon name="trash-outline" />}
          label="Delete"
          onPress={openSheet}
          size="sm"
          variant="quiet"
        />
      )}
      <Sheet lazy onClose={() => setOpen(false)} open={open}>
        <DeleteConfirm
          isFocused={() => navigation.isFocused()}
          mutation={mutation}
          onCancel={() => setOpen(false)}
          onError={() => setOpen(true)}
          target={target}
        />
      </Sheet>
    </>
  );
}
