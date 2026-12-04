import Ionicons from '@react-native-vector-icons/ionicons/static';
import { useRef, useState, type RefObject } from 'react';
// oxlint-disable-next-line no-restricted-imports
import { TextInput, type TextInputInstance, View } from 'react-native';

import { AnimatedView } from '@/components/animated-view';
import { PresstableOpacity } from '@/components/presstable';
import { Spinner } from '@/components/spinner';
import { useDelayedBusy } from '@/components/use-delayed-busy';
import { cn } from '@/lib/cn';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { useThemeColor } from '@/lib/theme-color';

/**
 * The search icon overlays the input and passes touches through, so a tap on it focuses the field.
 * The clear button sits beside TextInput (overlapping pressables lose touches to Android's EditText)
 * and the input has `min-w-0` so Firefox lets it shrink (docs/solutions/android-pressable-over-textinput.md,
 * docs/solutions/firefox-flex-input-wont-shrink.md).
 */
export function SearchField({
  value,
  onChangeText,
  onClear,
  loading,
  placeholder,
  accessibilityLabel,
  autoFocus,
  ref,
  className,
}: {
  value: string;
  onChangeText: (value: string) => void;
  onClear?: () => void;
  loading: boolean;
  placeholder: string;
  accessibilityLabel: string;
  autoFocus?: boolean;
  ref?: RefObject<TextInputInstance | null>;
  className?: string;
}) {
  const ownRef = useRef<TextInputInstance>(null);
  const inputRef = ref ?? ownRef;
  const [focused, setFocused] = useState(false);
  const busy = useDelayedBusy(loading);
  const muted = useThemeColor('--color-muted');
  const accent = useThemeColor('--color-accent');
  const border = useThemeColor('--color-border');
  return (
    <AnimatedView
      className={cn('flex-row items-center border bg-surface rounded-full', className)}
      style={{
        borderColor: focused ? accent : border,
        transitionProperty: 'borderColor',
        transitionDuration: DURATION.color,
        transitionTimingFunction: EASE_OUT,
      }}
    >
      <View className="pointer-events-none absolute start-4 top-0 bottom-0 justify-center">
        <View className="size-5 items-center justify-center">
          {busy ? (
            <Spinner accessibilityLabel="Searching" />
          ) : (
            <Ionicons color={muted} name="search-outline" size={18} />
          )}
        </View>
      </View>
      <TextInput
        accessibilityLabel={accessibilityLabel}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        autoFocus={autoFocus}
        // react-native-web blurs a single-line field on Enter, and the next keys
        // go nowhere. Native keeps blurring, which hides the keyboard.
        blurOnSubmit={process.env.EXPO_OS !== 'web'}
        className="flex-1 h-11 min-w-0 text-input text-foreground ps-12 pe-4 py-0 font-sans outline-none caret-accent"
        onBlur={() => setFocused(false)}
        onChangeText={onChangeText}
        onFocus={() => setFocused(true)}
        placeholder={placeholder}
        placeholderTextColor={muted}
        ref={inputRef}
        returnKeyType="search"
        selectionColor={accent}
        value={value}
      />
      {value !== '' && (
        <PresstableOpacity
          accessibilityLabel="Clear search"
          accessibilityRole="button"
          className="size-11 items-center justify-center"
          onMouseDown={(event) => event.preventDefault()}
          onPress={() => {
            if (onClear) onClear();
            else onChangeText('');
            inputRef.current?.focus();
          }}
        >
          <View className="size-6 items-center justify-center rounded-full bg-border">
            <Ionicons color={muted} name="close" size={14} />
          </View>
        </PresstableOpacity>
      )}
    </AnimatedView>
  );
}
