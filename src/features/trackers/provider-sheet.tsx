import Ionicons from '@react-native-vector-icons/ionicons/static';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { PersonAvatar } from '@/features/person/person-avatar';
import { PresstableScale } from '@/components/presstable';
import { ProviderIcon } from '@/components/provider-icon';
import { Sheet } from '@/components/sheet';
import { SheetHeader } from '@/components/sheet-header';
import { Skeleton } from '@/components/skeleton';
import { CONNECT_BUTTONS } from '@/features/trackers/connect-buttons';
import { LetterboxdAdvancedSetup } from '@/features/trackers/letterboxd-advanced-setup';
import type { ProviderSheetState } from '@/features/trackers/provider-connections';
import { capabilityLabels } from '@/features/trackers/provider-style';
import { useProviderAccount } from '@/features/trackers/use-provider-account';
import { haptics } from '@/lib/haptics';
import { openExternalUrl } from '@/lib/open-external-url';
import { PROVIDERS } from '@/lib/providers/registry';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { useThemeColor } from '@/lib/theme-color';
import { useDisconnectProvider } from '@/state/session';

/** Mount one per screen: multiple `ModalBottomSheet` instances under `SheetProvider` mismeasure `'content'` detents as full screen height. */
export function ProviderSheet({
  sheet,
  onClose,
}: {
  sheet: ProviderSheetState | null;
  onClose: () => void;
}) {
  return (
    <Sheet autoFocus onClose={onClose} open={sheet?.open ?? false}>
      {sheet != null && (
        <ProviderSheetContent
          connected={sheet.openedConnected}
          id={sheet.id}
          onDone={onClose}
          stale={sheet.openedStale}
        />
      )}
    </Sheet>
  );
}

function ProviderSheetContent({
  id,
  connected,
  onDone,
  stale,
}: {
  id: ProviderId;
  connected: boolean;
  onDone: () => void;
  stale: boolean;
}) {
  const disconnect = useDisconnectProvider();
  function disconnectAndClose() {
    haptics.destructive();
    disconnect(id);
    onDone();
  }
  const account = useProviderAccount(id, connected);
  const ConnectButton = CONNECT_BUTTONS[id];
  const { label } = PROVIDERS[id];
  const name = account.username ?? `${label} account`;
  const { profileUrl } = account;
  const a11yLabel =
    account.username == null ? `Connected to ${label}` : `Connected as ${account.username}`;
  const muted = useThemeColor('--color-muted');
  const disconnectNote = (
    <Text className="text-muted font-sans text-sm">
      Disconnect signs Shinobu out of {label} on this device. Your {label} account and its data do
      not change.
    </Text>
  );
  const accountCard = (
    <View className="flex-row items-center gap-3 bg-background border border-border rounded-lg px-4 py-3">
      {account.loading === true ? (
        <Skeleton className="size-11 rounded-full" />
      ) : (
        <PersonAvatar headshot={account.avatar ?? ''} name={name} size="sm" />
      )}
      <View className="flex-1 min-w-0">
        {account.loading === true ? (
          <Skeleton className="h-4 w-24 rounded my-1" />
        ) : (
          <Text className="text-foreground font-sans-semibold text-base" numberOfLines={1}>
            {name}
          </Text>
        )}
        <View className="flex-row items-center gap-1.5 mt-0.5">
          <View className="size-1.5 rounded-full bg-success" />
          <Text className="text-muted font-sans text-sm">Connected</Text>
        </View>
      </View>
      {profileUrl != null && <Ionicons color={muted} name="open-outline" size={16} />}
    </View>
  );

  return (
    <>
      <SheetHeader>
        <View className="size-10 rounded-md bg-background border border-border items-center justify-center">
          <ProviderIcon id={id} size={22} />
        </View>
        <SheetHeader.Content>
          <SheetHeader.Title>{label}</SheetHeader.Title>
          <SheetHeader.Subtitle>{capabilityLabels(id).join(' · ')}</SheetHeader.Subtitle>
        </SheetHeader.Content>
      </SheetHeader>

      {connected ? (
        <View className="mt-5 gap-4">
          {profileUrl == null ? (
            <View accessible accessibilityLabel={a11yLabel}>
              {accountCard}
            </View>
          ) : (
            <PresstableScale
              accessibilityHint={`Opens your ${label} profile`}
              accessibilityLabel={a11yLabel}
              accessibilityRole="link"
              className="rounded-lg"
              minScale={0.99}
              onPress={() => openExternalUrl(profileUrl)}
            >
              {accountCard}
            </PresstableScale>
          )}
          {disconnectNote}
          <Button label="Disconnect" onPress={disconnectAndClose} />
        </View>
      ) : (
        <View className="mt-5 gap-4">
          <ConnectButton />
          {stale && disconnectNote}
          {stale && <Button label="Disconnect" onPress={disconnectAndClose} variant="quiet" />}
        </View>
      )}
      {id === Provider.Letterboxd && <LetterboxdAdvancedSetup />}
    </>
  );
}
