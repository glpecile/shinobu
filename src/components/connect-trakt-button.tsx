import { useMutation } from '@tanstack/react-query';
import * as Schema from 'effect/Schema';
import { loadAsync, ResponseType } from 'expo-auth-session';
import { openAuthSessionAsync } from 'expo-web-browser';
import { useId } from 'react';
import { Controller, useForm, type Control } from 'react-hook-form';
import { Platform, Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { Collapsible } from '@/components/collapsible';
import { InlineLink } from '@/components/inline-link';
import { Steps } from '@/components/steps';
import { TextField } from '@/components/text-field';
import { schemaResolver } from '@/lib/schema-resolver';
import { TRAKT_CREATE_APP_URL } from '@/lib/providers/external-urls';
import { TRAKT_AUTHORIZE_URL } from '@/lib/providers/trakt/config';
import {
  getTraktRedirectUri,
  TRAKT_CORS_ORIGINS,
  TRAKT_REDIRECT_URIS,
} from '@/lib/providers/trakt/redirect-uri';
import { Provider } from '@/lib/providers/types';
import { exchangeTraktCode } from '@/state/queries/trakt';
import { beginOAuthFlow, redirectToOAuth } from '@/state/session/oauth-flow';
import { useProviderCredentials } from '@/state/session/use-provider-credentials';

const discovery = {
  authorizationEndpoint: TRAKT_AUTHORIZE_URL,
  tokenEndpoint: 'https://api.trakt.tv/oauth/token',
};

const hex64 = (label: string) =>
  Schema.Trim.check(
    Schema.isNonEmpty({ message: `Paste your ${label} first.` }),
    Schema.isPattern(/^[0-9a-f]{64}$/i, {
      message: `That doesn’t look like a ${label} — it’s a 64-character hex string on your Trakt app’s page.`,
    }),
  );

const credentialsSchema = Schema.Struct({
  clientId: hex64('Client ID'),
  clientSecret: hex64('Client Secret'),
});

type CredentialsForm = typeof credentialsSchema.Type;

function CopyValue({ value, hint }: { value: string; hint?: string }) {
  return (
    <View className="flex-row items-center gap-2">
      <View className="border border-border bg-surface px-2 py-1 rounded-md">
        <Text className="text-foreground font-sans text-xs" selectable>
          {value}
        </Text>
      </View>
      {hint != null && <Text className="text-muted font-sans text-xs">{hint}</Text>}
    </View>
  );
}

function CredentialInput({
  control,
  name,
  placeholder,
  returnKeyType,
  errorId,
  onSubmit,
}: {
  control: Control<CredentialsForm>;
  name: keyof CredentialsForm;
  placeholder: string;
  returnKeyType: 'next' | 'done';
  errorId?: string;
  onSubmit: () => void;
}) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <TextField
          accessibilityLabel={placeholder}
          errorId={errorId}
          onBlur={field.onBlur}
          onChangeText={field.onChange}
          onSubmitEditing={onSubmit}
          placeholder={placeholder}
          ref={field.ref}
          returnKeyType={returnKeyType}
          value={field.value}
        />
      )}
    />
  );
}

function useTraktConnect() {
  const [credentials, saveCredentials, clearCredentials] = useProviderCredentials(Provider.Trakt);
  const redirectUri = getTraktRedirectUri();

  const connect = useMutation({
    networkMode: 'always',
    mutationFn: async (clientId: string) => {
      const request = await loadAsync(
        {
          clientId,
          responseType: ResponseType.Code,
          redirectUri,
          // Trakt does not support PKCE; including code_challenge causes the
          // authorization endpoint to reject the request.
          usePKCE: false,
        },
        discovery,
      );
      if (request.url == null) throw new Error('Trakt auth request has no URL');

      if (Platform.OS === 'web') {
        beginOAuthFlow(Provider.Trakt, request.state);
        await redirectToOAuth(request.url);
        return;
      }

      const result = await openAuthSessionAsync(request.url, redirectUri);
      if (result.type !== 'success') return;

      const code = new URL(result.url).searchParams.get('code');
      if (code == null) throw new Error('Trakt returned no authorization code');

      await exchangeTraktCode({ code, redirectUri });
    },
    onError: (error) => console.error('Trakt connect failed', error),
  });

  return {
    connect,
    credentials,
    saveCredentials,
    clearCredentials,
    redirectUri,
  };
}

export function ConnectTraktButton() {
  const errorId = useId();
  const { connect, credentials, saveCredentials, clearCredentials, redirectUri } =
    useTraktConnect();

  const {
    control,
    handleSubmit,
    setFocus,
    formState: { errors },
  } = useForm<CredentialsForm>({
    defaultValues: {
      clientId: credentials?.clientId ?? '',
      clientSecret: credentials?.clientSecret ?? '',
    },
    resolver: schemaResolver(credentialsSchema),
  });
  const submitCredentials = handleSubmit((values) => {
    saveCredentials(values);
    connect.mutate(values.clientId);
  });

  if (credentials == null) {
    const redirectUris = TRAKT_REDIRECT_URIS.includes(redirectUri)
      ? TRAKT_REDIRECT_URIS
      : [...TRAKT_REDIRECT_URIS, redirectUri];

    return (
      <View className="w-full gap-4">
        <Text className="text-muted font-sans text-sm">
          Shinobu talks to Trakt through your own (free) Trakt API app — one-time setup, about a
          minute.
        </Text>

        <Collapsible>
          <Collapsible.Title>How to create the Trakt app</Collapsible.Title>
          <Collapsible.Content>
            <Steps>
              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Create an app at{' '}
                  <InlineLink inApp={false} url={TRAKT_CREATE_APP_URL}>
                    {TRAKT_CREATE_APP_URL.replace('https://', '')}
                  </InlineLink>
                  . Name and description can be anything (e.g. "Shinobu").
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  In <Text className="text-foreground font-sans-semibold">Redirect uri</Text>, paste
                  all of these (one per line) so the same app works on every device:
                </Text>
                {redirectUris.map((uri) => (
                  <CopyValue
                    hint={uri === redirectUri ? '← this device' : undefined}
                    key={uri}
                    value={uri}
                  />
                ))}
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  In{' '}
                  <Text className="text-foreground font-sans-semibold">
                    Javascript (cors) origins
                  </Text>{' '}
                  (needed for the web app):
                </Text>
                {TRAKT_CORS_ORIGINS.map((origin) => (
                  <CopyValue key={origin} value={origin} />
                ))}
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Under <Text className="text-foreground font-sans-semibold">Permissions</Text>,
                  tick <Text className="text-foreground font-sans-semibold">/scrobble</Text>{' '}
                  (required for logging watches).{' '}
                  <Text className="text-foreground font-sans-semibold">/checkin</Text> is optional.
                </Text>
              </Steps.Item>

              <Steps.Item>
                <Text className="text-muted font-sans text-sm">
                  Save the app, then copy its{' '}
                  <Text className="text-foreground font-sans-semibold">Client ID</Text> and{' '}
                  <Text className="text-foreground font-sans-semibold">Client Secret</Text> —
                  connecting needs both — and paste them below.
                </Text>
              </Steps.Item>
            </Steps>
          </Collapsible.Content>
        </Collapsible>

        <CredentialInput
          control={control}
          errorId={errors.clientId && `${errorId}-id`}
          name="clientId"
          onSubmit={() => setFocus('clientSecret')}
          placeholder="Trakt Client ID"
          returnKeyType="next"
        />
        {errors.clientId != null && (
          <FieldError id={`${errorId}-id`}>
            {errors.clientId.message}
          </FieldError>
        )}
        <CredentialInput
          control={control}
          errorId={errors.clientSecret && `${errorId}-secret`}
          name="clientSecret"
          onSubmit={() => submitCredentials()}
          placeholder="Trakt Client Secret"
          returnKeyType="done"
        />
        {errors.clientSecret != null && (
          <FieldError id={`${errorId}-secret`}>
            {errors.clientSecret.message}
          </FieldError>
        )}
        <Button
          icon={<Button.Icon name="link-outline" />}
          label="Save & Connect"
          loading={connect.isPending}
          loadingLabel="Connecting…"
          onPress={() => void submitCredentials()}
        />
      </View>
    );
  }

  return (
    <View className="items-center gap-3">
      {connect.isError && (
        <FieldError>
          Could not connect. Tap Connect to try again.
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Connect Trakt"
        loading={connect.isPending}
        loadingLabel="Connecting…"
        onPress={() => connect.mutate(credentials.clientId)}
      />
      <Button
        icon={<Button.Icon name="create-outline" />}
        label="Edit API credentials"
        onPress={() => clearCredentials()}
        size="sm"
        variant="ghost"
      />
    </View>
  );
}
