import { useMutation } from '@tanstack/react-query';
import { openAuthSessionAsync } from 'expo-web-browser';
import { Platform } from 'react-native';

import { beginSimklAuthFlow } from '@/lib/providers/simkl/authorize';
import { simklClientId } from '@/lib/providers/simkl/config';
import { getSimklRedirectUri } from '@/lib/providers/simkl/redirect-uri';
import { Provider } from '@/lib/providers/types';
import { exchangeSimklCode } from '@/state/queries/simkl';
import { simklAuthFlow } from '@/state/session/auth-flows';
import { redirectToOAuth } from '@/state/session/oauth-flow';
import { bundledElseEntered } from '@/state/session/provider-config';
import { useEnteredClientId } from '@/state/session/use-provider-credentials';

export function useSimklConnect() {
  const storedClientId = useEnteredClientId(Provider.Simkl);
  const embeddedClientId = simklClientId();
  const clientId = bundledElseEntered(embeddedClientId, storedClientId);

  const connect = useMutation({
    networkMode: 'always',
    mutationFn: async (id: string) => {
      const redirectUri = getSimklRedirectUri();
      const url = await beginSimklAuthFlow(simklAuthFlow, { clientId: id, redirectUri });

      if (Platform.OS === 'web') {
        await redirectToOAuth(url);
        return;
      }

      const result = await openAuthSessionAsync(url, redirectUri);
      if (result.type !== 'success') {
        simklAuthFlow.clear();
        return;
      }

      const returned = new URL(result.url).searchParams;
      const code = returned.get('code');
      if (code == null) {
        simklAuthFlow.clear();
        throw new Error('Simkl returned no authorization code');
      }

      await exchangeSimklCode({
        code,
        state: returned.get('state') ?? '',
        redirectUri,
      });
    },
    onError: (error) => console.error('Simkl connect failed', error),
  });

  return { connect, clientId, embeddedClientId };
}
