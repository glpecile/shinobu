import Ionicons from '@react-native-vector-icons/ionicons/static';
import { View } from 'react-native';

import { ProviderIcon } from '@/components/provider-icon';
import { SettingsRail } from '@/features/settings/settings-rail';
import { useProviderAccount } from '@/features/trackers/use-provider-account';
import { useThemeColor } from '@/lib/theme-color';
import { PROVIDERS } from '@/lib/providers/registry';
import type { ProviderId } from '@/lib/providers/types';

export function ProviderCard({
  id,
  connected,
  reconnectReason,
  onOpenSheet,
}: {
  id: ProviderId;
  connected: boolean;
  reconnectReason?: string;
  onOpenSheet: () => void;
}) {
  const { username } = useProviderAccount(id, connected);
  const { label } = PROVIDERS[id];
  const muted = useThemeColor('--color-muted');

  let statusText = 'Not connected';
  if (connected) statusText = username ?? 'Connected';
  else if (reconnectReason != null)
    statusText = `${reconnectReason} Reconnect to resume syncing.`;

  let status = (
    <SettingsRail.Subtitle lines={reconnectReason == null ? undefined : 2}>
      {statusText}
    </SettingsRail.Subtitle>
  );
  if (connected) {
    status = (
      <View className="flex-row items-center gap-1.5">
        <View className="size-1.5 rounded-full bg-success mt-0.5" />
        <View className="flex-1 min-w-0">
          <SettingsRail.Subtitle>{statusText}</SettingsRail.Subtitle>
        </View>
      </View>
    );
  }

  return (
    <SettingsRail.Row>
      <SettingsRail.Target accessibilityLabel={`${label} settings, ${statusText}`} onPress={onOpenSheet}>
        <SettingsRail.Lead>
          <View className="size-9 rounded-md bg-background border border-border items-center justify-center">
            <ProviderIcon id={id} size={22} />
          </View>
        </SettingsRail.Lead>
        <SettingsRail.Text>
          <SettingsRail.Title>{label}</SettingsRail.Title>
          {status}
        </SettingsRail.Text>
        <Ionicons color={muted} name="chevron-forward" size={18} />
      </SettingsRail.Target>
    </SettingsRail.Row>
  );
}
