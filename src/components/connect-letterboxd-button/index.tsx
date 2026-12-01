import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { Controller, useForm } from 'react-hook-form';
import { z } from 'zod';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { TextField } from '@/components/text-field';
import { validateLetterboxdUsername } from '@/state/queries/letterboxd';
import { connectLetterboxd } from '@/state/session/letterboxd';

const usernameSchema = z.object({
  username: z
    .string()
    .trim()
    .min(1, 'Enter your Letterboxd username first.')
    .regex(/^[a-zA-Z0-9_-]+$/, 'Just the username — no URL or @, only letters, numbers, - and _.'),
});

type UsernameForm = z.infer<typeof usernameSchema>;

export function ConnectLetterboxdButton() {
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
    resolver: zodResolver(usernameSchema),
  });

  const submit = handleSubmit((values) => check.mutate(values.username.trim()));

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
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            onSubmitEditing={() => submit()}
            placeholder="Letterboxd username"
            returnKeyType="done"
            value={field.value}
          />
        )}
      />
      {errors.username != null && (
        <Text className="text-accent font-sans text-xs" role="alert">
          {errors.username.message}
        </Text>
      )}
      {check.data === false && (
        <Text className="text-accent font-sans text-xs" role="alert">
          No Letterboxd member with that username — check the spelling.
        </Text>
      )}
      {check.isError && (
        <Text className="text-accent font-sans text-xs" role="alert">
          Could not reach Letterboxd. Try again.
        </Text>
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
