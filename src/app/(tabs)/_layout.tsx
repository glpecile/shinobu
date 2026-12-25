import { NativeTabs } from 'expo-router/native-tabs';
import { haptics } from '@/lib/haptics';

import { emitSearchFocusRequest } from '@/lib/search-focus-signal';
import { emitTabPress } from '@/lib/navigation/tab-double-tap';
import { useThemeColor } from '@/lib/theme-color';

export default function TabsLayout() {
  // NativeTabs renders outside ThemeProvider; without explicit backgroundColor, Android Material 3 paints the bar white.
  const background = useThemeColor('--color-background');
  const foreground = useThemeColor('--color-foreground');
  const accent = useThemeColor('--color-accent');
  const accentTonal = useThemeColor('--color-accent-tonal');
  const accentOnTonal = useThemeColor('--color-accent-on-tonal');
  const android =
    process.env.EXPO_OS === 'android'
      ? {
          iconColor: { default: foreground, selected: accentOnTonal },
          indicatorColor: accentTonal,
          // Material 3 hides inactive labels past 3 tabs unless labeled.
          labelVisibilityMode: 'labeled' as const,
          // Android falls back to tintColor unless selected is explicit, and reads font weight from default only.
          labelStyle: {
            default: { color: foreground },
            selected: { color: foreground },
          },
        }
      : {};

  return (
    // react-native-screens renders in its own Material 3 context, so indicatorColor/rippleColor flash blue unless overridden.
    <NativeTabs
      backgroundColor={background}
      // Accent at 18% and 24% alpha; accent is one hex in both themes.
      indicatorColor={`${accent}2E`}
      minimizeBehavior="onScrollDown"
      rippleColor={`${accent}3D`}
      screenListeners={{ tabPress: () => haptics.selection() }}
      tintColor={accent}
      {...android}
    >
      <NativeTabs.Trigger listeners={{ tabPress: () => emitTabPress('index') }} name="index">
        <NativeTabs.Trigger.Icon sf="house.fill" src={require('../../assets/tabs/home.png')} />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger listeners={{ tabPress: () => emitTabPress('diary') }} name="diary">
        <NativeTabs.Trigger.Icon sf="book.fill" src={require('../../assets/tabs/book.png')} />
        <NativeTabs.Trigger.Label>Diary</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger listeners={{ tabPress: () => emitTabPress('settings') }} name="settings">
        <NativeTabs.Trigger.Icon
          sf="gearshape.fill"
          src={require('../../assets/tabs/settings.png')}
        />
        <NativeTabs.Trigger.Label>Settings</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger
        listeners={{ tabPress: () => emitSearchFocusRequest() }}
        name="search"
        role="search"
      >
        <NativeTabs.Trigger.Icon
          sf="magnifyingglass"
          src={require('../../assets/tabs/search.png')}
        />
        <NativeTabs.Trigger.Label>Search</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
