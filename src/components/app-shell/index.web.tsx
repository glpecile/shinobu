import Ionicons from '@react-native-vector-icons/ionicons/static';
import { usePathname, useRouter } from 'expo-router';
import type { MouseEvent, ReactNode } from 'react';
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import type { TextStyle, ViewStyle } from 'react-native';
import { Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { PresstableOpacity } from '@/components/presstable';
import { Spinner } from '@/components/spinner';
import { hideActiveTooltip, Tooltip } from '@/components/tooltip';
import { useDelayedBusy } from '@/components/use-delayed-busy';
import { cn } from '@/lib/cn';
import { pageHasWindowControls, subscribeWindowResize } from '@/lib/ipad-window';
import { emitTabReselect, useTabRefreshing } from '@/lib/navigation/tab-double-tap';
import { emitSearchFocusRequest } from '@/lib/search-focus-signal';
import { CSS_EASE_IN_OUT, CSS_EASE_OUT, DURATION, EASE_IN_OUT } from '@/lib/motion';
import { usePushRoute } from '@/lib/navigation';
import { routes } from '@/lib/routes';
import { toggleSidebarCollapsed, useSidebarCollapsed } from '@/state/prefs/sidebar';

const RAIL_WIDTH = 64;
const tabBarProps = { 'data-shinobu-tab-bar': '' };
const ICON_COL = RAIL_WIDTH - 16;
const opacityTransition = {
  transitionDuration: `${DURATION.toggle}ms`,
  transitionProperty: 'opacity',
  transitionTimingFunction: CSS_EASE_OUT,
} as const;
const iconColorTransition = {
  transitionDuration: `${DURATION.color}ms`,
  transitionProperty: ['color', 'opacity'],
  transitionTimingFunction: CSS_EASE_OUT,
} as TextStyle;
const moveTiming = {
  transitionDuration: `${DURATION.toggle}ms`,
  transitionTimingFunction: CSS_EASE_IN_OUT,
} as ViewStyle;

type IoniconName = React.ComponentProps<typeof Ionicons>['name'];

interface NavItem {
  label: string;
  href: string;
  icon: IoniconName;
}

const NAV_ITEMS: NavItem[] = [
  { label: 'Home', href: routes.home, icon: 'home-outline' },
  { label: 'Diary', href: routes.diary, icon: 'reader-outline' },
  { label: 'Settings', href: routes.settings, icon: 'settings-outline' },
  { label: 'Search', href: routes.search, icon: 'search-outline' },
];

function tabFor(item: NavItem): string {
  return item.href === routes.home ? 'index' : item.href.slice(1);
}

function isActive(pathname: string, href: string): boolean {
  if (href === routes.home) return pathname === routes.home;
  return pathname === href || pathname.startsWith(`${href}/`);
}

/**
 * Touch browsers only raise the keyboard inside a user gesture, so search
 * navigation commits synchronously (`flushSync`) before requesting focus.
 */
function onNavItemPress(item: NavItem, active: boolean, pushRoute: (href: string) => void): void {
  if (item.href === routes.search) {
    if (!active) flushSync(() => pushRoute(item.href));
    emitSearchFocusRequest();
    return;
  }
  if (active) emitTabReselect(tabFor(item));
  else pushRoute(item.href);
}

function useNavRefreshing(item: NavItem): boolean {
  return useDelayedBusy(useTabRefreshing(tabFor(item)));
}

function NavIcon({ item, active, size }: { item: NavItem; active: boolean; size: number }) {
  const refreshing = useNavRefreshing(item);
  const reduceMotion = useReducedMotion();
  const color = active ? COLOR.accentOnTonal : COLOR.foreground;
  if (refreshing && !reduceMotion) return <Spinner color={color} size={size} />;
  return (
    <Ionicons
      color={color}
      name={item.icon}
      size={size}
      style={[iconColorTransition, refreshing && { opacity: 0.6 }]}
    />
  );
}

function preventMouseFocus(event: MouseEvent<HTMLElement>): void {
  event.preventDefault();
}

const visuallyHidden = {
  height: 1,
  overflow: 'hidden',
  position: 'absolute',
  width: 1,
} as const;

/**
 * `var()` rather than `useCSSVariable`: static web prerender has no DOM, so
 * JS-resolved colors bake fallback values into exported HTML that hydration
 * never patches.
 */
const COLOR = {
  accentOnTonal: 'var(--color-accent-on-tonal)',
  foreground: 'var(--color-foreground)',
} as const;

function RevealLabel({
  children,
  collapsed,
  animate,
  className,
}: {
  children: ReactNode;
  collapsed: boolean;
  animate: boolean;
  className: string;
}) {
  return (
    <Text
      className={cn('hidden md:flex', className)}
      numberOfLines={1}
      style={{
        flexShrink: 0,
        opacity: collapsed ? 0 : 1,
        ...(animate ? opacityTransition : null),
      }}
    >
      {children}
    </Text>
  );
}

function PanelIcon({
  color,
  collapsed,
  animate,
}: {
  color: string;
  collapsed: boolean;
  animate: boolean;
}) {
  return (
    <View
      style={{
        borderColor: color,
        borderRadius: 3.5,
        borderWidth: 1.75,
        height: 15,
        width: 18,
      }}
    >
      <View
        className={cn(
          animate && 'transition-transform motion-reduce:transition-none',
        )}
        style={{
          backgroundColor: color,
          bottom: 0,
          left: 4,
          position: 'absolute',
          top: 0,
          transform: [{ translateX: collapsed ? 6 : 0 }],
          width: 1.75,
          ...(animate ? moveTiming : null),
        }}
      />
    </View>
  );
}

function SidebarToggle({
  collapsed,
  animate,
  onToggle,
}: {
  collapsed: boolean;
  animate: boolean;
  onToggle: () => void;
}) {
  return (
    <Tooltip label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} side="right">
      <PresstableOpacity
        accessibilityLabel={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
        accessibilityRole="button"
        accessibilityState={{ expanded: !collapsed }}
        aria-expanded={!collapsed}
        className="h-14 items-center justify-center"
        onPress={onToggle}
        pressBehavior="immediate"
        style={{ width: ICON_COL }}
      >
        <PanelIcon color={COLOR.foreground} collapsed={collapsed} animate={animate} />
      </PresstableOpacity>
    </Tooltip>
  );
}

function SidebarItem({
  item,
  active,
  collapsed,
  animate,
  onPress,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  animate: boolean;
  onPress: () => void;
}) {
  return (
    <Tooltip label={collapsed ? item.label : ''} side="right">
      <PresstableOpacity
        accessibilityLabel={item.label}
        aria-current={active ? 'page' : undefined}
        className="h-11 flex-row items-center rounded-xl"
        onMouseDown={item.href === routes.search ? preventMouseFocus : undefined}
        onPress={onPress}
      >
        <View className="items-center justify-center" style={{ width: ICON_COL }}>
          <NavIcon active={active} item={item} size={22} />
        </View>
        <RevealLabel
          className="font-sans-semibold text-base text-foreground"
          collapsed={collapsed}
          animate={animate}
        >
          {item.label}
        </RevealLabel>
      </PresstableOpacity>
    </Tooltip>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const pushRoute = usePushRoute();
  const collapsed = useSidebarCollapsed();
  const reduceMotion = useReducedMotion();
  const windowControls = useSyncExternalStore(
    subscribeWindowResize,
    pageHasWindowControls,
    () => false,
  );
  const [navAnimated, setNavAnimated] = useState(true);
  const activeIndex = NAV_ITEMS.findIndex((item) => isActive(pathname, item.href));
  const activeTab = activeIndex >= 0 ? tabFor(NAV_ITEMS[activeIndex]) : '';
  const activeRefreshing = useTabRefreshing(activeTab);
  const [announcement, setAnnouncement] = useState({ tab: activeTab, text: '' });
  if (announcement.tab !== activeTab) setAnnouncement({ tab: activeTab, text: '' });
  else if (activeRefreshing && announcement.text !== 'Refreshing')
    setAnnouncement({ tab: activeTab, text: 'Refreshing' });
  else if (!activeRefreshing && announcement.text === 'Refreshing')
    setAnnouncement({ tab: activeTab, text: 'Refreshed' });
  const [lastNavIndex, setLastNavIndex] = useState(activeIndex);
  if (activeIndex >= 0 && activeIndex !== lastNavIndex) setLastNavIndex(activeIndex);
  const pillStyle = {
    opacity: activeIndex < 0 ? 0 : 1,
    pointerEvents: 'none',
    transitionDuration: reduceMotion || !navAnimated ? 0 : DURATION.toggle,
    transitionProperty: ['transform', 'opacity'],
    transitionTimingFunction: EASE_IN_OUT,
  } as const;

  // Transitions arm only on user toggle so the post-hydration sync to a stored collapsed pref snaps instead of sliding.
  const [animated, setAnimated] = useState(false);
  function userToggleSidebar(animate = true): void {
    hideActiveTooltip();
    setAnimated(animate);
    toggleSidebarCollapsed();
  }
  const toggleSidebarFromKeyboard = useEffectEvent(() => userToggleSidebar(false));

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Enter' || event.key === ' ') setNavAnimated(false);
      if (event.key === 'b' && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        // A held ⌘B would toggle the sidebar on every key repeat.
        if (!event.repeat) toggleSidebarFromKeyboard();
      }
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const onSearch = isActive(pathname, routes.search);
  // Capture phase: react-native-web's TextInput stops every keydown, so ⌘K and
  // ⌘B would do nothing while a field has focus.
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'k' || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      setNavAnimated(false);
      // push-guard-exempt: a ⌘K keypress, not a press.
      if (!onSearch) flushSync(() => router.push(routes.search));
      emitSearchFocusRequest();
    }
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onSearch, router]);

  return (
    <View
      className={cn(
        'flex-1 flex-col-reverse md:flex-row bg-background pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]',
        windowControls && 'pt-7',
      )}
    >
      <View
        aria-label="Primary"
        className={cn(
          'border-t border-border bg-background overflow-hidden md:px-2',
          'pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pt-3',
          'md:h-full md:w-60 md:border-t-0 md:border-r md:pt-6 md:pb-0 md:flex-col',
          // Keep width `auto` below `md` (never `w-full`) so crossing `md` snaps instead
          // of transitioning and latching Legend List's width.
          // Tailwind has no width-only transition.
          animated && 'md:transition-[width] md:motion-reduce:transition-none',
          collapsed && 'md:w-16',
        )}
        {...tabBarProps}
        role="navigation"
        style={animated ? moveTiming : undefined}
        onPointerDown={() => setNavAnimated(true)}
      >
        <PresstableOpacity
          accessibilityLabel="Home"
          className="hidden md:flex h-10 mb-6 flex-row items-center"
          onPress={() => {
            if (!isActive(pathname, routes.home)) router.replace(routes.home);
          }}
        >
          <View className="items-center justify-center" style={{ width: ICON_COL }}>
            <Text className="text-2xl font-display text-foreground">忍</Text>
          </View>
          <RevealLabel
            className="text-2xl font-display text-foreground tracking-tight"
            collapsed={collapsed}
            animate={animated}
          >
            Shinobu
          </RevealLabel>
        </PresstableOpacity>
        <View className="flex-row md:hidden">
          {lastNavIndex >= 0 && (
            <AnimatedView
              className="absolute top-0 left-0 items-center"
              style={{
                ...pillStyle,
                transform: [{ translateX: `${lastNavIndex * 100}%` }],
                width: `${100 / NAV_ITEMS.length}%`,
              }}
            >
              <View className="h-8 w-16 rounded-full bg-accent-tonal" />
            </AnimatedView>
          )}
          {NAV_ITEMS.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <PresstableOpacity
                accessibilityLabel={item.label}
                accessibilityRole="button"
                aria-current={active ? 'page' : undefined}
                className="flex-1 items-center justify-center gap-1"
                key={item.href}
                onMouseDown={item.href === routes.search ? preventMouseFocus : undefined}
                onPress={() => onNavItemPress(item, active, pushRoute)}
              >
                <View className="h-8 w-16 items-center justify-center">
                  <NavIcon active={active} item={item} size={23} />
                </View>
                <Text className="text-xs font-sans text-foreground">{item.label}</Text>
              </PresstableOpacity>
            );
          })}
        </View>
        <View className="hidden md:flex md:flex-col md:gap-1">
          {lastNavIndex >= 0 && (
            <AnimatedView
              className="absolute top-0 left-0 right-0 h-12"
              style={{
                ...pillStyle,
                transform: [{ translateY: `${lastNavIndex * 100}%` }],
              }}
            >
              <View className="h-11 rounded-xl bg-accent-tonal" />
            </AnimatedView>
          )}
          {NAV_ITEMS.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <SidebarItem
                active={active}
                collapsed={collapsed}
                animate={animated}
                item={item}
                key={item.href}
                onPress={() => onNavItemPress(item, active, pushRoute)}
              />
            );
          })}
        </View>
        <View className="hidden md:flex mt-auto items-start">
          <SidebarToggle collapsed={collapsed} animate={animated} onToggle={userToggleSidebar} />
        </View>
      </View>
      <Text accessibilityLiveRegion="polite" style={visuallyHidden}>
        {announcement.text}
      </Text>
      <View className="flex-1 overflow-hidden" role="main">
        {children}
      </View>
    </View>
  );
}
