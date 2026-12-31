import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { useSimklConnect } from '@/components/connect-simkl-button';
import { ProviderIcon } from '@/components/provider-icon';
import { cn } from '@/lib/cn';
import { usePushRoute } from '@/lib/navigation';
import { Provider } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { useSimklNeedsReconnect } from '@/state/session';

/**
 * Shown while a stored Simkl session cannot be used: a session from before
 * AUTH V2, or one whose refresh Simkl refused.
 */
export function SimklReconnectBanner({ className }: { className?: string }) {
  const needsReconnect = useSimklNeedsReconnect();
  return (
    <View accessibilityLiveRegion="polite">
      {needsReconnect && <Banner className={className} />}
    </View>
  );
}

function Banner({ className }: { className?: string }) {
  const { connect, clientId } = useSimklConnect();
  const pushRoute = usePushRoute();
  return (
    <View className={cn('gap-3 rounded-xl bg-surface p-3', className)}>
      <View className="flex-row items-center gap-2">
        <ProviderIcon id={Provider.Simkl} size={16} />
        <Text className="flex-1 font-sans text-sm text-foreground">
          Sign in to Simkl again. Until you do, Shinobu does not read from or log to Simkl.
        </Text>
      </View>
      {connect.isError && (
        <FieldError>
          Could not connect. Try again.
        </FieldError>
      )}
      <Button
        className="self-start"
        icon={<Button.Icon name="link-outline" />}
        label="Reconnect Simkl"
        loading={connect.isPending}
        loadingLabel="Connecting…"
        onPress={() =>
          clientId === '' ? pushRoute(routes.settings) : connect.mutate(clientId)
        }
        size="sm"
      />
    </View>
  );
}
