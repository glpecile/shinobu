import Ionicons from '@react-native-vector-icons/ionicons/static';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Schema from 'effect/Schema';
import { useId, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { Collapsible } from '@/components/collapsible';
import { InlineLink } from '@/components/inline-link';
import { RailHead } from '@/components/rail-head';
import { Steps } from '@/components/steps';
import { TextField } from '@/components/text-field';
import { SettingsRail } from '@/features/settings/settings-rail';
import { TMDB_API_SETTINGS_URL } from '@/lib/providers/external-urls';
import { TMDB_API_BASE_URL } from '@/lib/providers/tmdb/config';
import { schemaResolver } from '@/lib/schema-resolver';
import { useThemeColor } from '@/lib/theme-color';
import { mediaDetailsQueryKeys } from '@/state/queries/media-details';
import { tmdbQueryKeys } from '@/state/queries/tmdb';
import {
  clearTmdbToken,
  hasBuilderTmdbToken,
  saveTmdbToken,
  storedTmdbToken,
} from '@/state/session/tmdb-token';

const tokenSchema = Schema.Struct({
  token: Schema.Trim.check(
    Schema.isNonEmpty({ message: 'Paste your API Read Access Token first.' }),
    Schema.isPattern(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, {
      message:
        'That looks like the short v3 API Key. Shinobu needs the long “API Read Access Token” from the same page.',
    }),
  ),
});

type TokenForm = typeof tokenSchema.Type;

async function tokenWorks(token: string): Promise<boolean> {
  const response = await fetch(`${TMDB_API_BASE_URL}/authentication`, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
  return response.ok;
}

export function ConnectTmdbTokenSection() {
  const errorId = useId();
  const [saved, setSaved] = useState<string | null>(() => storedTmdbToken());
  const queryClient = useQueryClient();
  const muted = useThemeColor('--color-muted');

  const {
    control,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<TokenForm>({
    defaultValues: { token: '' },
    resolver: schemaResolver(tokenSchema),
  });

  function dropTokenlessCaches() {
    queryClient.removeQueries({ queryKey: mediaDetailsQueryKeys.all });
    queryClient.removeQueries({ queryKey: tmdbQueryKeys.all });
  }

  const check = useMutation({
    mutationFn: tokenWorks,
    onSuccess: (accepted, token) => {
      if (!accepted) return;
      saveTmdbToken(token);
      setSaved(token);
      reset({ token: '' });
      dropTokenlessCaches();
    },
  });

  const submit = handleSubmit((values) => check.mutate(values.token));

  function clear() {
    clearTmdbToken();
    setSaved(null);
    check.reset();
    reset({ token: '' });
    dropTokenlessCaches();
  }

  if (hasBuilderTmdbToken()) return null;

  const count = saved != null ? 'TMDB' : 'Not set';

  return (
    <SettingsRail.Section icon="image-outline" title="Metadata">
      <SettingsRail.Head label={`Metadata, ${count}`}>
        <RailHead.Icon name="image-outline">Metadata</RailHead.Icon>
        <RailHead.Count>{count}</RailHead.Count>
      </SettingsRail.Head>
      <SettingsRail.Row>
        <SettingsRail.Lead>
          <Ionicons color={muted} name="key-outline" size={18} />
        </SettingsRail.Lead>
        <SettingsRail.Text>
          <SettingsRail.Title>TMDB token</SettingsRail.Title>
          <SettingsRail.Subtitle>
            {saved != null ? 'Added' : 'Posters, cast, and people pages'}
          </SettingsRail.Subtitle>
        </SettingsRail.Text>
        {saved != null && (
          <Button
            accessibilityLabel="Remove TMDB token"
            className="shrink-0"
            icon={<Button.Icon name="trash-outline" />}
            label="Remove"
            onPress={clear}
            size="md"
            variant="quiet"
          />
        )}
      </SettingsRail.Row>
      {saved == null && (
        <SettingsRail.Row>
          <View className="flex-1 gap-4">
            <Text className="text-muted font-sans text-sm">
              Without a TMDB token, detail pages use your trackers’ metadata, and people and studio
              pages stay closed. The token is free.
            </Text>

            <Collapsible>
              <Collapsible.Title>How to get your TMDB token</Collapsible.Title>
              <Collapsible.Content>
                <Steps>
                  <Steps.Item>
                    <Text className="text-muted font-sans text-sm">
                      Open{' '}
                      <InlineLink inApp={false} url={TMDB_API_SETTINGS_URL}>
                        {TMDB_API_SETTINGS_URL.replace('https://', '')}
                      </InlineLink>{' '}
                      and sign in (creating an account is free).
                    </Text>
                  </Steps.Item>

                  <Steps.Item>
                    <Text className="text-muted font-sans text-sm">
                      Request an API key if you don’t have one — pick{' '}
                      <Text className="text-foreground font-sans-semibold">Developer</Text>,
                      personal use.
                    </Text>
                  </Steps.Item>

                  <Steps.Item>
                    <Text className="text-muted font-sans text-sm">
                      Copy the long{' '}
                      <Text className="text-foreground font-sans-semibold">
                        API Read Access Token
                      </Text>{' '}
                      — not the short API Key — and paste it below.
                    </Text>
                  </Steps.Item>
                </Steps>
              </Collapsible.Content>
            </Collapsible>

            <Controller
              control={control}
              name="token"
              render={({ field }) => (
                <TextField
                  accessibilityLabel="TMDB API Read Access Token"
                  editable={!check.isPending}
                  errorId={errors.token != null || check.data === false ? errorId : undefined}
                  onBlur={field.onBlur}
                  onChangeText={(text) => {
                    check.reset();
                    field.onChange(text);
                  }}
                  onSubmitEditing={() => void submit()}
                  placeholder="API Read Access Token"
                  returnKeyType="done"
                  secureTextEntry
                  value={field.value}
                />
              )}
            />
            {errors.token != null && (
              <FieldError id={errorId}>{errors.token.message}</FieldError>
            )}
            {errors.token == null && check.data === false && (
              <FieldError id={errorId}>
                TMDB rejected that token. Copy the API Read Access Token again.
              </FieldError>
            )}
            {check.isError && (
              <FieldError>
                Couldn’t reach TMDB to check that token. Try again in a moment.
              </FieldError>
            )}
            <Button
              icon={<Button.Icon name="checkmark" />}
              label="Save token"
              loading={check.isPending}
              loadingLabel="Checking…"
              onPress={() => void submit()}
            />
          </View>
        </SettingsRail.Row>
      )}
    </SettingsRail.Section>
  );
}
