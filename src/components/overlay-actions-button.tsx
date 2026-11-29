import Ionicons from '@react-native-vector-icons/ionicons/static';
import { useState } from 'react';
import { View } from 'react-native';

import { AnimatedView } from '@/components/animated-view';
import { PresstableOpacity } from '@/components/presstable';
import { cn } from '@/lib/cn';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { useThemeColor, type ThemeColorToken } from '@/lib/theme-color';

export type OverlayActionsButtonSize = 'md' | 'lg';
export type OverlayActionsButtonTone = 'overlay' | 'surface';

const SIZE: Record<OverlayActionsButtonSize, { box: string; icon: number }> = {
  lg: { box: 'w-7 h-7', icon: 14 },
  md: { box: 'w-8 h-8', icon: 16 },
};

const SURFACE: Record<OverlayActionsButtonTone, string> = {
  overlay: 'bg-scrim',
  surface: 'bg-surface/95 border border-hairline',
};

const ICON_TOKEN: Record<OverlayActionsButtonTone, ThemeColorToken> = {
  overlay: '--color-on-scrim',
  surface: '--color-foreground',
};

/** Render beside the poster pressable: nesting gesture-handler buttons lets a press bubble into the poster underneath. */
export function OverlayActionsButton({
  label,
  onPress,
  onFocusChange,
  size = 'md',
  tone = 'overlay',
  visible = true,
  className,
}: {
  label: string;
  onPress: () => void;
  onFocusChange?: (focused: boolean) => void;
  size?: OverlayActionsButtonSize;
  tone?: OverlayActionsButtonTone;
  visible?: boolean;
  className?: string;
}) {
  const [focused, setFocused] = useState(false);
  const shown = visible || focused;
  const icon = useThemeColor(ICON_TOKEN[tone]);
  return (
    <AnimatedView
      className={cn(className)}
      onFocus={(event) => {
        // A mouse click focuses it too; only keyboard focus keeps it shown.
        const target: unknown = event.target;
        if (
          process.env.EXPO_OS === 'web' &&
          target instanceof HTMLElement &&
          !target.matches(':focus-visible')
        )
          return;
        setFocused(true);
        onFocusChange?.(true);
      }}
      onBlur={() => {
        setFocused(false);
        onFocusChange?.(false);
      }}
      style={{
        opacity: shown ? 1 : 0,
        pointerEvents: shown ? 'auto' : 'none',
        transitionProperty: 'opacity',
        transitionDuration: focused ? 0 : DURATION.exit,
        transitionTimingFunction: EASE_OUT,
      }}
    >
      <PresstableOpacity
        accessibilityLabel={label}
        accessibilityRole="button"
        className={cn(
          'items-center justify-center rounded-full w-11 h-11',
          size === 'md' && '-m-1.5',
          'web:focus-visible:outline-2 web:focus-visible:-outline-offset-2',
          tone === 'overlay'
            ? 'web:focus-visible:outline-on-scrim web:focus-visible:ring-2 web:focus-visible:ring-scrim'
            : 'web:focus-visible:outline-foreground',
        )}
        onPress={onPress}
      >
        <View
          className={cn('items-center justify-center rounded-full', SIZE[size].box, SURFACE[tone])}
        >
          <Ionicons color={icon} name="ellipsis-horizontal" size={SIZE[size].icon} />
        </View>
      </PresstableOpacity>
    </AnimatedView>
  );
}
