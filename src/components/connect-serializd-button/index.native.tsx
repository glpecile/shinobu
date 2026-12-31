import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { ProviderSigninWebView, type CookiePair } from '@/components/provider-signin-webview';
import { SERIALIZD_SIGN_IN_URL, SERIALIZD_WEB_ORIGIN } from '@/lib/providers/serializd/config';
import {
  extractSerializdLogin,
  type CapturedSerializdLogin,
} from '@/lib/providers/serializd/session-cookies';
import { validateSerializdToken } from '@/state/queries/serializd';
import { connectSerializd } from '@/state/session/serializd';

export function ConnectSerializdButton() {
  const [signingIn, setSigningIn] = useState(false);
  const verify = useMutation({
    // Never paused offline: the persister writes paused mutations to storage,
    // and these variables carry the access token.
    networkMode: 'always',
    mutationFn: async (captured: CapturedSerializdLogin) =>
      connectSerializd(await validateSerializdToken(captured.accessToken)),
  });

  return (
    <View className="w-full gap-3">
      <Text className="text-muted font-sans text-sm">
        Serializd has no public API, so Shinobu signs you in through a secure web view and keeps
        only the resulting access token on this device — your password is never sent to Shinobu.
      </Text>
      {verify.isError && (
        <FieldError>
          Could not verify your Serializd session. Try signing in again.
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Sign in to Serializd"
        loading={verify.isPending}
        loadingLabel="Verifying…"
        onPress={() => {
          verify.reset();
          setSigningIn(true);
        }}
      />

      <ProviderSigninWebView<CapturedSerializdLogin>
        cookieDomain={SERIALIZD_WEB_ORIGIN}
        extractSession={(cookies: CookiePair[]) => extractSerializdLogin(cookies)}
        onCaptured={(captured) => verify.mutate(captured)}
        onClose={() => setSigningIn(false)}
        title="Sign in to Serializd"
        uri={SERIALIZD_SIGN_IN_URL}
        visible={signingIn}
      />
    </View>
  );
}
