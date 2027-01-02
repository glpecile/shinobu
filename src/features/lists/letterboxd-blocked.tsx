import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { installLetterboxdScript, letterboxdScriptHint } from '@/lib/install-letterboxd-script';
import {
  useLetterboxdUserscript,
  useLetterboxdUserscriptUntrusted,
} from '@/lib/providers/letterboxd/userscript-bridge';
import { Provider } from '@/lib/providers/types';
import { ProviderListLink } from './list-header';

/** What to say when Cloudflare blocks the read of `pages`, such as "your tags". */
export function useLetterboxdBlocked(pages: string) {
  const hasScript = useLetterboxdUserscript('read');
  const untrusted = useLetterboxdUserscriptUntrusted();
  const needsScript = process.env.EXPO_OS === 'web' && !hasScript;
  return {
    body: `Letterboxd blocks ${pages} here. ${
      needsScript
        ? letterboxdScriptHint(untrusted, 'see them')
        : 'Open them on Letterboxd, or try again later.'
    }`,
    canInstall: needsScript && !untrusted,
  };
}

export function InstallScriptButton({ size }: { size?: 'sm' }) {
  return (
    <Button
      icon={<Button.Icon name="open-outline" />}
      label="Install Letterboxd script"
      onPress={installLetterboxdScript}
      size={size}
      variant="quiet"
    />
  );
}

/**
 * A block as content: in place of `pages`, or under the ones that loaded.
 * `onRetry` adds a button that reads them again.
 */
export function LetterboxdBlockedNote({
  pages,
  url,
  retrying,
  onRetry,
}: {
  pages: string;
  url: string;
  retrying?: boolean;
  onRetry?: () => unknown;
}) {
  const { body, canInstall } = useLetterboxdBlocked(pages);
  return (
    <View className="gap-3 items-start">
      <Text className="text-muted font-sans text-sm">{body}</Text>
      <View className="max-w-full flex-row flex-wrap gap-2">
        {canInstall && (
          <View className="max-w-full">
            <InstallScriptButton size="sm" />
          </View>
        )}
        <View className="max-w-full">
          <ProviderListLink provider={Provider.Letterboxd} size="sm" url={url} />
        </View>
        {onRetry != null && (
          <Button
            icon={<Button.Icon name="refresh" />}
            label="Try again"
            loading={retrying}
            onPress={() => void onRetry()}
            size="sm"
            variant="quiet"
          />
        )}
      </View>
    </View>
  );
}
