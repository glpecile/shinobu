import { useState, type Ref } from 'react';
import { Platform, type TextInputInstance, type TextInputProps } from 'react-native';
import { KeyboardController } from 'react-native-keyboard-controller';

import { AnimatedTextInput } from '@/components/animated-view';
import { cn } from '@/lib/cn';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { useThemeColor } from '@/lib/theme-color';

/**
 * `size="sm"` is `ios:h-8` (32pt) to match SwiftUI's small segmented control height.
 * Autofill is off unless the caller names a token, such as `autoComplete="current-password"`.
 * `errorId` is the `FieldError` id, set only while the field has an error.
 * A `returnKeyType="next"` field submits without a blur, so the keyboard stays open for the next field.
 */
export function TextField({
  size = 'md',
  errorId,
  ...props
}: Omit<TextInputProps, 'className'> & {
  ref?: Ref<TextInputInstance>;
  size?: 'sm' | 'md';
  errorId?: string;
}) {
  const [focused, setFocused] = useState(false);
  const muted = useThemeColor('--color-muted');
  const accent = useThemeColor('--color-accent');
  const border = useThemeColor('--color-border');
  // API 28 and below keep React Native's blur, which guards against refocus.
  const dismissOnDone =
    Platform.OS === 'android' &&
    Platform.Version > 28 &&
    props.returnKeyType === 'done' &&
    !props.multiline &&
    props.onSubmitEditing == null &&
    props.submitBehavior == null;
  return (
    <AnimatedTextInput
      autoCapitalize="none"
      autoComplete="off"
      autoCorrect={false}
      placeholderTextColor={muted}
      selectionColor={accent}
      cursorColor={accent}
      selectionHandleColor={accent}
      textAlignVertical={props.multiline ? 'top' : undefined}
      {...props}
      {...(errorId != null && { 'aria-invalid': true, 'aria-describedby': errorId })}
      submitBehavior={
        dismissOnDone
          ? 'submit'
          : (props.submitBehavior ?? (props.returnKeyType === 'next' ? 'submit' : undefined))
      }
      // react-native-web still fires Enter on a read-only field, such as one locked while its form submits.
      onSubmitEditing={
        dismissOnDone
          ? () => void KeyboardController.dismiss()
          : props.editable === false
            ? undefined
            : props.onSubmitEditing
      }
      // react-native-web ignores the `textAlign` prop, so centring rides as a class too.
      className={cn(
        'border bg-surface text-foreground px-4 py-3 rounded-full font-sans outline-none caret-accent',
        // iOS Safari zooms into a focused field under 16px.
        'web:text-base web:pointer-fine:text-sm',
        props.multiline && 'rounded-xl min-h-24',
        size === 'sm' && 'h-9 ios:h-8 px-3 py-0',
        props.textAlign === 'center' && 'text-center',
        props.inputMode === 'numeric' && 'tabular-nums',
      )}
      onBlur={(event) => {
        setFocused(false);
        props.onBlur?.(event);
      }}
      onFocus={(event) => {
        setFocused(true);
        props.onFocus?.(event);
      }}
      style={{
        borderColor: focused ? accent : border,
        transitionProperty: 'borderColor',
        transitionDuration: DURATION.color,
        transitionTimingFunction: EASE_OUT,
      }}
    />
  );
}
