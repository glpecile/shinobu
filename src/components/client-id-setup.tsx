import { zodResolver } from '@hookform/resolvers/zod';
import type { ReactNode } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { Text, View } from 'react-native';
import { z } from 'zod';

import { Button } from '@/components/button';
import { TextField } from '@/components/text-field';

/**
 * The bring-your-own-client-id form for a provider that needs no secret. The
 * children explain where the user creates the app; the form validates the id
 * and hands it to `onSubmit`, which saves it and starts the connect.
 */
export function ClientIdSetup({
  children,
  connecting,
  fieldLabel,
  inputMode,
  onSubmit,
  pattern,
  patternMessage,
}: {
  children: ReactNode;
  connecting: boolean;
  fieldLabel: string;
  inputMode?: 'numeric';
  onSubmit: (clientId: string) => void | Promise<void>;
  pattern: RegExp;
  patternMessage: string;
}) {
  const {
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm({
    defaultValues: { clientId: '' },
    resolver: zodResolver(
      z.object({
        clientId: z
          .string()
          .trim()
          .min(1, 'Paste your Client ID first.')
          .regex(pattern, patternMessage),
      }),
    ),
  });
  const submit = handleSubmit((values) => onSubmit(values.clientId));

  return (
    <View className="w-full gap-4">
      {children}
      <Controller
        control={control}
        name="clientId"
        render={({ field }) => (
          <TextField
            accessibilityLabel={fieldLabel}
            {...(inputMode != null ? { inputMode } : {})}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            onSubmitEditing={() => void submit()}
            placeholder={fieldLabel}
            returnKeyType="done"
            value={field.value}
          />
        )}
      />
      {errors.clientId != null && (
        <Text className="text-accent font-sans text-xs" role="alert">
          {errors.clientId.message}
        </Text>
      )}
      <Button
        icon={<Button.Icon name="link-outline" />}
        label="Save & Connect"
        loading={isSubmitting || connecting}
        loadingLabel="Connecting…"
        onPress={() => void submit()}
      />
    </View>
  );
}

/** A value, such as a redirect URI, that the user copies into their app registration. */
function Value({ children }: { children: string }) {
  return (
    <View className="border border-border bg-surface px-2 py-1 rounded-md self-start">
      <Text className="text-foreground font-sans text-xs" selectable>
        {children}
      </Text>
    </View>
  );
}

/** Clears the entered id so the form shows again. Only for builds that bundle no id. */
function EditButton({ onPress }: { onPress: () => void }) {
  return (
    <Button
      className="self-center"
      icon={<Button.Icon name="create-outline" />}
      label="Edit client ID"
      onPress={onPress}
      size="sm"
      variant="ghost"
    />
  );
}

ClientIdSetup.Value = Value;
ClientIdSetup.EditButton = EditButton;
