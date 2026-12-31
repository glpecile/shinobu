import { useMutation } from '@tanstack/react-query';
import { openAuthSessionAsync } from 'expo-web-browser';
import { Platform, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { ClientIdSetup, EditClientIdButton } from '@/components/client-id-setup';
import { Collapsible } from '@/components/collapsible';
import { InlineLink } from '@/components/inline-link';
import { Steps } from '@/components/steps';
import { SHINOBU_NATIVE_REDIRECT_URI, SHINOBU_WEB_DOMAIN } from '@/lib/config';
import { anilistAuthorizeUrl, anilistClientId } from '@/lib/providers/anilist/config';
import { ANILIST_CREATE_CLIENT_URL } from '@/lib/providers/external-urls';
import { Provider } from '@/lib/providers/types';
import { connectAniListFromRedirect } from '@/state/queries/anilist';
import { beginOAuthFlow, redirectToOAuth } from '@/state/session/oauth-flow';
import { bundledElseEntered } from '@/state/session/provider-config';
import { setProviderClientId } from '@/state/session/tokens';
import { useEnteredClientId } from '@/state/session/use-provider-credentials';

function redirectUriForThisDevice(): string {
  if (Platform.OS === 'web') {
    if (typeof window !== 'undefined' && window.location.origin) {
      return window.location.origin;
    }
    return SHINOBU_WEB_DOMAIN;
  }
  return SHINOBU_NATIVE_REDIRECT_URI;
}

function useAniListConnect() {
  const storedClientId = useEnteredClientId(Provider.AniList);
  const embeddedClientId = anilistClientId();
  const clientId = bundledElseEntered(embeddedClientId, storedClientId);

  const connect = useMutation({
    networkMode: 'always',
    mutationFn: async (id: string) => {
      if (Platform.OS === 'web') {
        const state = crypto.randomUUID();
        beginOAuthFlow(Provider.AniList, state);
        await redirectToOAuth(anilistAuthorizeUrl(id, state));
        return;
      }

      const result = await openAuthSessionAsync(
        anilistAuthorizeUrl(id),
        SHINOBU_NATIVE_REDIRECT_URI,
      );
      if (result.type !== 'success') return;
      if (!connectAniListFromRedirect(result.url)) {
        throw new Error('AniList returned no access token');
      }
    },
    onError: (error) => console.error('AniList connect failed', error),
  });

  return { connect, clientId, embeddedClientId };
}

export function ConnectAniListButton() {
  const { connect, clientId, embeddedClientId } = useAniListConnect();

  if (clientId === '') {
    return (
      <ClientIdSetup
        onSubmit={(id) => {
          setProviderClientId(Provider.AniList, id);
          connect.mutate(id);
        }}
      >
        <Text className="text-muted font-sans text-sm">
          Shinobu talks to AniList through your own (free) AniList API client — one-time setup,
          under a minute, no secret needed.
        </Text>

        <Collapsible>
          <Collapsible.Title>How to create the AniList client</Collapsible.Title>
          <Collapsible.Content>
            <Steps>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Create a client at{' '}
                  <InlineLink inApp={false} url={ANILIST_CREATE_CLIENT_URL}>
                    {ANILIST_CREATE_CLIENT_URL.replace('https://', '')}
                  </InlineLink>
                  . Name can be anything (e.g. "Shinobu").
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Set <Text className="text-foreground font-sans-semibold">Redirect URL</Text> to
                  exactly:
                </Text>
                <ClientIdSetup.Value>{redirectUriForThisDevice()}</ClientIdSetup.Value>
                <Text className="text-muted font-sans text-xs">
                  AniList allows one redirect URL per client — to connect on another device type
                  too, create a second client there.
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Save, then copy the client’s{' '}
                  <Text className="text-foreground font-sans-semibold">ID</Text> (a short number)
                  and paste it below.
                </Text>
              </Steps.Item>
            </Steps>
          </Collapsible.Content>
        </Collapsible>

        <ClientIdSetup.Field
          accessibilityLabel="AniList Client ID"
          inputMode="numeric"
          placeholder="AniList Client ID"
          validate={(id) =>
            /^\d+$/.test(id) ||
            'That doesn’t look like a Client ID — it’s the short number on your AniList client’s page.'
          }
        />
      </ClientIdSetup>
    );
  }

  return (
    <View className="w-full gap-3">
      <Text className="text-muted font-sans text-sm">
        You sign in on AniList’s own site, and Shinobu keeps only the resulting access token on this
        device — your password is never sent to Shinobu.
      </Text>
      {connect.isError && (
        <FieldError>
          Could not connect. Tap Connect to try again.
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Connect AniList"
        loading={connect.isPending}
        loadingLabel="Connecting…"
        onPress={() => connect.mutate(clientId)}
      />
      {embeddedClientId === '' && <EditClientIdButton provider={Provider.AniList} />}
    </View>
  );
}
