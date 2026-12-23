import { Children, createContext, type ReactNode, useContext, useState } from 'react';
import { Text, View } from 'react-native';

import { PresstableScale } from '@/components/presstable';
import { Rail } from '@/components/rail';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import { useWindowDimensions } from '@/lib/window-dimensions';

const OPTION_WIDTH = 84;
const GAP = 10;

function useOptionWidth(): number {
  return OPTION_WIDTH * Math.max(1, useWindowDimensions().fontScale);
}

const GroupContext = createContext<{
  scrollable: boolean;
  value: string;
  select: (next: string) => void;
}>({
  scrollable: false,
  value: '',
  select: () => undefined,
});
const CheckedContext = createContext(false);

export function PreviewPicker<T extends string>({
  children,
  initialScrollIndex,
  label,
  onSelect,
  value,
}: {
  children: ReactNode;
  initialScrollIndex?: number;
  label: string;
  onSelect: (next: T) => void;
  value: T;
}) {
  function select(next: string) {
    if (next === value) return;
    haptics.selection();
    onSelect(next as T);
  }

  const scrollable = initialScrollIndex != null;
  return (
    <GroupContext.Provider value={{ scrollable, value, select }}>
      <View
        accessibilityLabel={label}
        accessibilityRole={process.env.EXPO_OS === 'web' ? undefined : 'radiogroup'}
        className={scrollable ? 'w-full' : 'w-full max-w-sm flex-row gap-2.5'}
      >
        {scrollable ? (
          <PreviewRail initialIndex={initialScrollIndex}>{children}</PreviewRail>
        ) : (
          children
        )}
      </View>
    </GroupContext.Provider>
  );
}

function PreviewRail({ children, initialIndex }: { children: ReactNode; initialIndex: number }) {
  // Reopening the section remounts this rail. Keep it still when a visible option is tapped.
  const [index] = useState(initialIndex);
  const [width, setWidth] = useState(0);
  const optionWidth = useOptionWidth();
  const step = optionWidth + GAP;
  const maxOffset = Children.count(children) * step - GAP - width;
  const centered = index * step - (width - optionWidth) / 2;
  const x = width > 0 ? Math.max(0, Math.min(centered, maxOffset)) : 0;

  return (
    <Rail
      contentOffset={{ x, y: 0 }}
      fadeStart
      scrollEnabled={maxOffset > 0}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <Rail.Content style={{ gap: GAP }}>{children}</Rail.Content>
    </Rail>
  );
}

function Option({ children, value }: { children: ReactNode; value: string }) {
  const group = useContext(GroupContext);
  const checked = value === group.value;
  const optionWidth = useOptionWidth();
  return (
    <PresstableScale
      // The web Presstable is always a button, so aria-pressed carries the state there.
      accessibilityRole={process.env.EXPO_OS === 'web' ? 'button' : 'radio'}
      accessibilityState={{ checked }}
      aria-pressed={process.env.EXPO_OS === 'web' ? checked : undefined}
      className={cn(
        'items-center gap-2 rounded-xl web:focus-visible:outline-2 web:focus-visible:outline-foreground web:focus-visible:outline-offset-2',
        !group.scrollable && 'flex-1',
      )}
      style={group.scrollable ? { width: optionWidth } : undefined}
      onPress={() => group.select(value)}
      pressBehavior="immediate"
    >
      <CheckedContext.Provider value={checked}>{children}</CheckedContext.Provider>
    </PresstableScale>
  );
}

function Preview({ children, className }: { children: ReactNode; className?: string }) {
  const checked = useContext(CheckedContext);
  return (
    <View
      className={cn(
        'w-full rounded-xl border-2 border-transparent p-0.5',
        checked && 'border-foreground',
      )}
    >
      <View className={cn('w-full overflow-hidden rounded-lg', className)}>
        {children}
        <View
          className="absolute inset-0 rounded-lg border border-border"
          style={{ pointerEvents: 'none' }}
        />
      </View>
    </View>
  );
}

function Label({ children }: { children: ReactNode }) {
  return (
    <Text className="font-sans text-sm text-foreground" numberOfLines={1}>
      {children}
    </Text>
  );
}

PreviewPicker.Option = Option;
PreviewPicker.Preview = Preview;
PreviewPicker.Label = Label;
