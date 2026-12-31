import type { ReactNode } from 'react';
import { Text } from 'react-native';

/** An error under a field or a connect button. Pass `id` as the field's `errorId` too. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <Text className="text-accent-on-tonal font-sans text-xs" nativeID={id} role="alert">
      {children}
    </Text>
  );
}
