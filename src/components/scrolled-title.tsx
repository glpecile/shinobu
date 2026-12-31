import { createContext, type ReactNode, type RefObject, useContext, useRef } from 'react';
import { Text, View, type ViewInstance } from 'react-native';
import {
  type SharedValue,
  useAnimatedReaction,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { AnimatedView } from '@/components/animated-view';
import {
  FLOATING_BACK_BUTTON_GAP,
  FLOATING_BACK_BUTTON_SIZE,
  useFloatingBackButtonClearance,
  useFloatingBackButtonTop,
} from '@/components/floating-back-button';
import { cn } from '@/lib/cn';

interface AnchorFrame {
  y: number;
  height: number;
}

interface ScrolledTitleContextValue {
  contentRef: RefObject<ViewInstance | null>;
  anchorRef: RefObject<ViewInstance | null>;
  scrollY: SharedValue<number>;
  anchor: SharedValue<AnchorFrame>;
  measure: () => void;
}

const ScrolledTitleContext = createContext<ScrolledTitleContextValue | null>(null);

function useScrolledTitleContext(caller: string): ScrolledTitleContextValue {
  const context = useContext(ScrolledTitleContext);
  if (context == null) throw new Error(`${caller} must render inside <ScrolledTitle>`);
  return context;
}

function clamp01(value: number): number {
  'worklet';
  return Math.min(1, Math.max(0, value));
}

export function ScrolledTitle({ children }: { children: ReactNode }) {
  const contentRef = useRef<ViewInstance>(null);
  const anchorRef = useRef<ViewInstance>(null);
  const scrollY = useSharedValue(0);
  const anchor = useSharedValue<AnchorFrame>({ y: 0, height: 0 });

  function measure() {
    const content = contentRef.current;
    if (content == null) return;
    anchorRef.current?.measureLayout(content, (_x, y, _width, height) => {
      // A screen parked under a pushed one lays out at zero (web hides it with
      // `display: none`); keep the real frame so the bar doesn't exit and re-enter.
      if (height === 0) return;
      anchor.set({ y, height });
    });
  }

  // Re-measure on scroll start: `onLayout` misses shifts caused by ancestor layout changes.
  useAnimatedReaction(
    () => scrollY.get() > 0,
    (scrolled, wasScrolled) => {
      if (scrolled && wasScrolled === false) scheduleOnRN(measure);
    },
  );

  return (
    <ScrolledTitleContext.Provider value={{ contentRef, anchorRef, scrollY, anchor, measure }}>
      <View className="flex-1 bg-background">{children}</View>
    </ScrolledTitleContext.Provider>
  );
}

export function useScrolledTitle() {
  const { scrollY } = useScrolledTitleContext('useScrolledTitle');
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.set(event.contentOffset.y);
  });
  return { scrollY, onScroll, scrollEventThrottle: 16 as const };
}

/** Wraps the scroll content used to measure the anchor. */
function Content({ children }: { children: ReactNode }) {
  const { contentRef } = useScrolledTitleContext('ScrolledTitle.Content');
  return (
    <View collapsable={false} ref={contentRef}>
      {children}
    </View>
  );
}

/** Wraps the page's title, which is its `h1` on web. */
function Anchor({ children, className }: { children: ReactNode; className?: string }) {
  const { anchorRef, measure } = useScrolledTitleContext('ScrolledTitle.Anchor');
  return (
    <View
      aria-level={1}
      className={className}
      onLayout={measure}
      ref={anchorRef}
      role="heading"
    >
      {children}
    </View>
  );
}

/** The bar's height, so content that pins under it (a sticky list header) can offset by it. */
export function useScrolledTitleBarHeight(): number {
  return useFloatingBackButtonTop() + FLOATING_BACK_BUTTON_SIZE + FLOATING_BACK_BUTTON_GAP;
}

const TITLE_TRAVEL = FLOATING_BACK_BUTTON_SIZE + FLOATING_BACK_BUTTON_GAP;
/** Fade distance before content reaches the bar. */
const BAR_FADE = 16;

/** Fades artwork into the page before content reaches the bar. */
function Artwork({ children, contentTop }: { children: ReactNode; contentTop: number }) {
  const barHeight = useScrolledTitleBarHeight();
  const { scrollY } = useScrolledTitleContext('ScrolledTitle.Artwork');
  const style = useAnimatedStyle(() => ({
    opacity: 1 - clamp01(scrollY.get() / (contentTop - barHeight)),
  }));
  return (
    <AnimatedView className="size-full" style={style}>
      {children}
    </AnimatedView>
  );
}

/** Follows the scroll, with no timer: the title rises at scroll speed behind the large title. */
function Bar({
  title,
  trailingAction = false,
  contentTop,
}: {
  title: string;
  trailingAction?: boolean;
  /** Where content starts on a page with `ScrolledTitle.Artwork`. */
  contentTop?: number;
}) {
  const reduceMotion = useReducedMotion();
  const clearance = useFloatingBackButtonClearance();
  const barHeight = useScrolledTitleBarHeight();
  const { scrollY, anchor } = useScrolledTitleContext('ScrolledTitle.Bar');
  const opaqueAt = (contentTop ?? clearance) - barHeight;
  const barStyle = useAnimatedStyle(() => ({
    opacity: clamp01(1 + (scrollY.get() - opaqueAt) / BAR_FADE),
  }));
  const titleStyle = useAnimatedStyle(() => {
    const { y, height } = anchor.get();
    const past = scrollY.get() - (y + height - barHeight);
    const risen = height === 0 ? 0 : clamp01(past / TITLE_TRAVEL);
    return reduceMotion
      ? { opacity: risen }
      : { transform: [{ translateY: (1 - risen) * TITLE_TRAVEL }] };
  });
  return (
    <AnimatedView
      aria-hidden
      className={cn(
        'absolute top-0 left-0 right-0 justify-end pl-16 pr-6 bg-background border-b border-border overflow-hidden',
        trailingAction && 'pr-16',
      )}
      style={[
        { pointerEvents: 'none', height: barHeight, paddingBottom: FLOATING_BACK_BUTTON_GAP },
        barStyle,
      ]}
    >
      <AnimatedView
        className="justify-center"
        style={[{ height: FLOATING_BACK_BUTTON_SIZE }, titleStyle]}
      >
        <Text
          className="font-display text-lg text-foreground"
          maxFontSizeMultiplier={1.4}
          numberOfLines={1}
        >
          {title}
        </Text>
      </AnimatedView>
    </AnimatedView>
  );
}

ScrolledTitle.Content = Content;
ScrolledTitle.Anchor = Anchor;
ScrolledTitle.Artwork = Artwork;
ScrolledTitle.Bar = Bar;
