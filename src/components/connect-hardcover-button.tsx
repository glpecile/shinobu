import { useMutation } from '@tanstack/react-query';
import { openAuthSessionAsync } from 'expo-web-browser';
import { Platform, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { ClientIdSetup, EditClientIdButton } from '@/components/client-id-setup';
import { Collapsible } from '@/components/collapsible';
import { InlineLink } from '@/components/inline-link';
import { Steps } from '@/components/steps';
import { beginHardcoverAuthFlow } from '@/lib/providers/hardcover/authorize';
import { HARDCOVER_SCOPES, hardcoverClientId } from '@/lib/providers/hardcover/config';
import {
  getHardcoverRedirectUri,
  hardcoverRedirectUris,
} from '@/lib/providers/hardcover/redirect-uri';
import {
  HARDCOVER_CREATE_APP_URL,
  HARDCOVER_GOODREADS_IMPORT_URL,
} from '@/lib/providers/external-urls';
import { Provider } from '@/lib/providers/types';
import { exchangeHardcoverCode } from '@/state/queries/hardcover';
import { hardcoverAuthFlow } from '@/state/session/auth-flows';
import { bundledElseEntered } from '@/state/session/provider-config';
import { setProviderClientId } from '@/state/session/tokens';
import { useEnteredClientId } from '@/state/session/use-provider-credentials';

export function ConnectHardcoverButton() {
  const bundledClientId = hardcoverClientId();
  const enteredClientId = useEnteredClientId(Provider.Hardcover);
  const clientId = bundledElseEntered(bundledClientId, enteredClientId);
  const connect = useMutation({
    networkMode: 'always',
    mutationFn: async (id: string) => {
      const redirectUri = getHardcoverRedirectUri();
      const url = await beginHardcoverAuthFlow(hardcoverAuthFlow, { clientId: id, redirectUri });

      if (Platform.OS === 'web') {
        window.location.assign(url);
        return;
      }

      const result = await openAuthSessionAsync(url, redirectUri);
      if (result.type !== 'success') {
        hardcoverAuthFlow.clear();
        return;
      }

      const returned = new URL(result.url).searchParams;
      const code = returned.get('code');
      if (code == null) {
        hardcoverAuthFlow.clear();
        throw new Error('Hardcover returned no authorization code');
      }

      await exchangeHardcoverCode({
        code,
        state: returned.get('state') ?? '',
        iss: returned.get('iss'),
        redirectUri,
      });
    },
    onError: (error) => console.error('Hardcover connect failed', error),
  });

  if (clientId === '') {
    return (
      <ClientIdSetup
        onSubmit={(id) => {
          setProviderClientId(Provider.Hardcover, id);
          connect.mutate(id);
        }}
      >
        <Text className="text-muted font-sans text-sm">
          Connect through your own free Hardcover app. You set it up once, and it needs no secret.
        </Text>

        <Collapsible>
          <Collapsible.Title>How to create the Hardcover app</Collapsible.Title>
          <Collapsible.Content>
            <Steps>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Create an app at{' '}
                  <InlineLink inApp={false} url={HARDCOVER_CREATE_APP_URL}>
                    {HARDCOVER_CREATE_APP_URL.replace('https://', '')}
                  </InlineLink>
                  . Set <Text className="text-foreground font-sans-semibold">Application type</Text>{' '}
                  to “Mobile, desktop, or CLI”. You cannot change it later.
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Add each <Text className="text-foreground font-sans-semibold">Redirect URI</Text>{' '}
                  below, exactly as written:
                </Text>
                {hardcoverRedirectUris().map((uri) => (
                  <ClientIdSetup.Value key={uri}>{uri}</ClientIdSetup.Value>
                ))}
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Allow these scopes, and turn off the Device Authorization Grant:
                </Text>
                <Text className="text-foreground font-sans text-xs" selectable>
                  {HARDCOVER_SCOPES.join(', ')}
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Save, then copy the app’s{' '}
                  <Text className="text-foreground font-sans-semibold">Client ID</Text> and paste it
                  below.
                </Text>
              </Steps.Item>
            </Steps>
          </Collapsible.Content>
        </Collapsible>

        <ClientIdSetup.Field
          accessibilityLabel="Hardcover Client ID"
          placeholder="Hardcover Client ID"
          validate={(id) =>
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
            'That doesn’t look like a Client ID. Copy the ID from your Hardcover app’s page, not a token.'
          }
        />
      </ClientIdSetup>
    );
  }

  return (
    <View className="w-full gap-3">
      <Text className="text-muted font-sans text-sm">
        You sign in on Hardcover’s own site. Shinobu keeps only the resulting tokens on this device
        and never sees your password.
      </Text>
      <Text className="text-muted font-sans text-sm">
        Coming from Goodreads?{' '}
        <InlineLink url={HARDCOVER_GOODREADS_IMPORT_URL}>
          Import your Goodreads library into Hardcover
        </InlineLink>{' '}
        first.
      </Text>
      {connect.isError && (
        <FieldError>
          Could not connect. Tap Connect to try again.
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Connect Hardcover"
        loading={connect.isPending}
        loadingLabel="Connecting…"
        onPress={() => connect.mutate(clientId)}
      />
      {bundledClientId === '' && <EditClientIdButton provider={Provider.Hardcover} />}
    </View>
  );
}
