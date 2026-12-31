import { useMutation } from '@tanstack/react-query';
import * as Schema from 'effect/Schema';
import { useId } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { TextField } from '@/components/text-field';
import { schemaResolver } from '@/lib/schema-resolver';
import { loginSerializd } from '@/state/queries/serializd';
import { connectSerializd } from '@/state/session/serializd';

const credentialsSchema = Schema.Struct({
  email: Schema.Trim.check(Schema.isNonEmpty({ message: 'Enter your Serializd email.' })),
  password: Schema.String.check(Schema.isNonEmpty({ message: 'Enter your password.' })),
});

type CredentialsForm = typeof credentialsSchema.Type;

export function ConnectSerializdButton() {
  const errorId = useId();
  const login = useMutation({
    // Never paused offline: the persister writes paused mutations to storage,
    // and these variables carry the password.
    networkMode: 'always',
    mutationFn: (values: CredentialsForm) =>
      loginSerializd({ email: values.email.trim(), password: values.password }).then((session) =>
        connectSerializd(session),
      ),
  });

  const {
    control,
    handleSubmit,
    setFocus,
    formState: { errors },
  } = useForm<CredentialsForm>({
    defaultValues: { email: '', password: '' },
    resolver: schemaResolver(credentialsSchema),
  });

  const submit = handleSubmit((values) => login.mutate(values));

  return (
    <View className="w-full gap-3">
      <Text className="text-muted font-sans text-sm">
        Sign in with your Serializd email and password. Shinobu exchanges them for an access token
        and keeps only the token — your password is never stored.
      </Text>
      <Controller
        control={control}
        name="email"
        render={({ field }) => (
          <TextField
            accessibilityLabel="Serializd email"
            autoComplete="email"
            editable={!login.isPending}
            errorId={errors.email && `${errorId}-email`}
            keyboardType="email-address"
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            onSubmitEditing={() => setFocus('password')}
            placeholder="Serializd email"
            returnKeyType="next"
            value={field.value}
          />
        )}
      />
      {errors.email != null && (
        <FieldError id={`${errorId}-email`}>{errors.email.message}</FieldError>
      )}
      <Controller
        control={control}
        name="password"
        render={({ field }) => (
          <TextField
            accessibilityLabel="Serializd password"
            autoComplete="current-password"
            editable={!login.isPending}
            errorId={errors.password && `${errorId}-password`}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            onSubmitEditing={() => submit()}
            placeholder="Password"
            ref={field.ref}
            returnKeyType="done"
            secureTextEntry
            value={field.value}
          />
        )}
      />
      {errors.password != null && (
        <FieldError id={`${errorId}-password`}>{errors.password.message}</FieldError>
      )}
      {login.error != null && (
        <FieldError>
          {loginErrorText(login.error.message)}
        </FieldError>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Connect Serializd"
        loading={login.isPending}
        loadingLabel="Connecting…"
        onPress={() => void submit()}
      />
    </View>
  );
}

function loginErrorText(message: string): string {
  return message.replace(/^serializd:\s*/i, '');
}
