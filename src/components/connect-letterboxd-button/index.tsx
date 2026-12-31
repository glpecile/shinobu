import { useMutation } from '@tanstack/react-query';
import * as Schema from 'effect/Schema';
import { useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { TextField } from '@/components/text-field';
import { schemaResolver } from '@/lib/schema-resolver';
import { validateLetterboxdUsername } from '@/state/queries/letterboxd';
import { connectLetterboxd } from '@/state/session/letterboxd';

const usernameSchema = Schema.Struct({
  username: Schema.Trim.check(
    Schema.isNonEmpty({ message: 'Enter your Letterboxd username first.' }),
    Schema.isPattern(/^[a-zA-Z0-9_-]+$/, {
      message: 'Just the username — no URL or @, only letters, numbers, - and _.',
    }),
  ),
});

type UsernameForm = typeof usernameSchema.Type;

export function ConnectLetterboxdButton() {
  const errorId = useId();
  const check = useMutation({
    mutationFn: validateLetterboxdUsername,
    onSuccess: (exists, username) => {
      if (exists) connectLetterboxd(username);
    },
  });

  const {
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<UsernameForm>({
    defaultValues: { username: '' },
    resolver: schemaResolver(usernameSchema),
  });

  const fieldError =
    errors.username?.message ??
    (check.data === false
      ? 'No Letterboxd member with that username — check the spelling.'
      : undefined);

  const submit = handleSubmit((values) => check.mutate(values.username));

  return (
    <View className="w-full gap-3">
      <Text className="text-muted font-sans text-sm">
        Connect your public Letterboxd profile to read your watchlist and diary. For film logging,
        use the mobile app or the optional browser script under Advanced setup below.
      </Text>
      <Controller
        control={control}
        name="username"
        render={({ field }) => (
          <TextField
            accessibilityLabel="Letterboxd username"
            editable={!check.isPending}
            errorId={fieldError && errorId}
            onBlur={field.onBlur}
            onChangeText={(text) => {
              check.reset();
              field.onChange(text);
            }}
            onSubmitEditing={() => submit()}
            placeholder="Letterboxd username"
            returnKeyType="done"
            value={field.value}
          />
        )}
      />
      {fieldError != null && <FieldError id={errorId}>{fieldError}</FieldError>}
      {check.isError && (
        <FieldError>
          Could not reach Letterboxd. Try again.
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Connect Letterboxd"
        loading={check.isPending}
        loadingLabel="Checking…"
        onPress={() => void submit()}
      />
    </View>
  );
}
