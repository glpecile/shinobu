import { Text, View } from 'react-native';

import { AnimatedView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { useSimklConnect } from '@/components/connect-simkl-button';
import { ProviderIcon } from '@/components/provider-icon';
import { sectionFading } from '@/components/section-enter';
import { cn } from '@/lib/cn';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { usePushRoute } from '@/lib/navigation';
import { Provider } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { useSimklNeedsReconnect } from '@/state/session';

/**
 * Shown while a stored Simkl session cannot be used: a session from before
 * AUTH V2, or one whose refresh Simkl refused. Until a reconnect, Simkl is out
 * of every read and log, so the home screen says so instead of only the
 * trackers card.
 */
export function SimklReconnectBanner({ className }: { className?: string }) {
  if (!useSimklNeedsReconnect()) return null;
  return <Banner className={className} />;
}

function Banner({ className }: { className?: string }) {
  const { connect, clientId } = useSimklConnect();
  const pushRoute = usePushRoute();
  return (
    <AnimatedView
      accessibilityLiveRegion="polite"
      className={cn('gap-3 rounded-xl bg-surface p-3', className)}
      style={{
        animationName: sectionFading,
        animationDuration: `${DURATION.swap}ms`,
        animationTimingFunction: EASE_OUT,
      }}
    >
      <View className="flex-row items-center gap-2">
        <ProviderIcon id={Provider.Simkl} size={16} />
        <Text className="flex-1 font-sans text-sm text-foreground">
          Sign in to Simkl again. Until you do, Shinobu does not read from or log to Simkl.
        </Text>
      </View>
      {connect.isError && (
        <Text className="font-sans text-xs text-accent" role="alert">
          Could not connect. Try again.
        </Text>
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
        variant="quiet"
      />
    </AnimatedView>
  );
}
