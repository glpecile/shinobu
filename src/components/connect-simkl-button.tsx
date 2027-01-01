import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { ClientIdSetup, EditClientIdButton } from '@/components/client-id-setup';
import { Collapsible } from '@/components/collapsible';
import { InlineLink } from '@/components/inline-link';
import { Steps } from '@/components/steps';
import { useSimklConnect } from '@/components/use-simkl-connect';
import { SIMKL_CREATE_APP_URL } from '@/lib/providers/external-urls';
import { SIMKL_REDIRECT_URIS } from '@/lib/providers/simkl/redirect-uri';
import { Provider } from '@/lib/providers/types';
import { setProviderClientId } from '@/state/session/tokens';

export function ConnectSimklButton() {
  const { connect, clientId, embeddedClientId } = useSimklConnect();

  if (clientId === '') {
    return (
      <ClientIdSetup
        onSubmit={(id) => {
          setProviderClientId(Provider.Simkl, id);
          connect.mutate(id);
        }}
      >
        <Text className="text-muted font-sans text-sm">
          This build ships no Simkl client id — connect through your own (free) Simkl app instead.
          One-time setup, under a minute, no secret needed.
        </Text>

        <Collapsible>
          <Collapsible.Title>How to create the Simkl app</Collapsible.Title>
          <Collapsible.Content>
            <Steps>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Create an app at{' '}
                  <InlineLink inApp={false} url={SIMKL_CREATE_APP_URL}>
                    {SIMKL_CREATE_APP_URL.replace('https://', '')}
                  </InlineLink>
                  . Pick the{' '}
                  <Text className="text-foreground font-sans-semibold">
                    Mobile, desktop & browser apps
                  </Text>{' '}
                  type. Name can be anything (e.g. "Shinobu").
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Add every <Text className="text-foreground font-sans-semibold">Redirect URI</Text>{' '}
                  below to the app, each exactly as written:
                </Text>
                {SIMKL_REDIRECT_URIS.map((uri) => (
                  <ClientIdSetup.Value key={uri}>{uri}</ClientIdSetup.Value>
                ))}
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
          accessibilityLabel="Simkl Client ID"
          placeholder="Simkl Client ID"
          validate={(id) =>
            /^[\w-]{16,}$/.test(id) ||
            'That doesn’t look like a Client ID. Copy it from your Simkl app’s page.'
          }
        />
      </ClientIdSetup>
    );
  }

  return (
    <View className="w-full gap-3">
      <Text className="text-muted font-sans text-sm">
        You sign in on Simkl’s own site, and Shinobu keeps only the resulting tokens on this device
        — your password is never sent to Shinobu.
      </Text>
      {connect.isError && (
        <FieldError>
          Could not connect. Tap Connect to try again.
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Connect Simkl"
        loading={connect.isPending}
        loadingLabel="Connecting…"
        onPress={() => connect.mutate(clientId)}
      />
      {embeddedClientId === '' && <EditClientIdButton provider={Provider.Simkl} />}
    </View>
  );
}
