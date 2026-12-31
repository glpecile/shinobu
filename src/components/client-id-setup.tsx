import { type ComponentProps, createContext, type ReactNode, useContext, useId } from 'react';
import { type Control, Controller, useForm } from 'react-hook-form';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldError } from '@/components/field-error';
import { TextField } from '@/components/text-field';
import type { ProviderId } from '@/lib/providers/types';
import { useConnectedProviders } from '@/state/session';
import { clearProviderClientId } from '@/state/session/tokens';

type ClientIdForm = { clientId: string };

const ClientIdFormContext = createContext<{
  control: Control<ClientIdForm>;
  submit: () => void;
} | null>(null);

/**
 * The bring-your-own-client-id form for a provider that needs no secret. The
 * children explain where the user creates the app and hold a
 * `ClientIdSetup.Field`. `onSubmit` gets the trimmed id; it saves the id and
 * starts the connect.
 */
export function ClientIdSetup({
  children,
  onSubmit,
}: {
  children: ReactNode;
  onSubmit: (clientId: string) => void;
}) {
  const { control, handleSubmit } = useForm<ClientIdForm>({ defaultValues: { clientId: '' } });
  const submit = () => void handleSubmit((values) => onSubmit(values.clientId.trim()))();

  return (
    <ClientIdFormContext.Provider value={{ control, submit }}>
      <View className="w-full gap-4">
        {children}
        <Button
          icon={<Button.Icon name="link-outline" />}
          label="Save & Connect"
          onPress={submit}
        />
      </View>
    </ClientIdFormContext.Provider>
  );
}

/** The id field and its error. `validate` gets the trimmed id and returns true or a message. */
function Field({
  validate,
  ...props
}: Omit<
  ComponentProps<typeof TextField>,
  'onBlur' | 'onChangeText' | 'onSubmitEditing' | 'returnKeyType' | 'value'
> & { validate: (clientId: string) => true | string }) {
  const form = useContext(ClientIdFormContext);
  const errorId = useId();
  if (form == null) throw new Error('ClientIdSetup.Field renders inside ClientIdSetup');

  return (
    <Controller
      control={form.control}
      name="clientId"
      render={({ field, fieldState }) => (
        <>
          <TextField
            {...props}
            errorId={fieldState.error && errorId}
            onBlur={field.onBlur}
            onChangeText={field.onChange}
            onSubmitEditing={form.submit}
            returnKeyType="done"
            value={field.value}
          />
          {fieldState.error != null && (
            <FieldError id={errorId}>{fieldState.error.message}</FieldError>
          )}
        </>
      )}
      rules={{
        validate: (value) => {
          const clientId = value.trim();
          return clientId === '' ? 'Paste your Client ID first.' : validate(clientId);
        },
      }}
    />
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

ClientIdSetup.Field = Field;
ClientIdSetup.Value = Value;

/**
 * Clears the provider's entered id so `ClientIdSetup` shows again. Renders
 * nothing while the provider is connected, because its session refreshes with
 * that id.
 */
export function EditClientIdButton({ provider }: { provider: ProviderId }) {
  const connected = useConnectedProviders().includes(provider);
  if (connected) return null;

  return (
    <Button
      className="self-center"
      icon={<Button.Icon name="create-outline" />}
      label="Edit client ID"
      onPress={() => clearProviderClientId(provider)}
      size="sm"
      variant="ghost"
    />
  );
}
