import { type ReactNode, useEffect, useState } from 'react';
import { Modal, ScrollView, View, type ViewInstance } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';
import { FadeInDown, FadeOutDown, useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { RailFadeColor } from '@/components/rail';
import { hasCoarsePointer } from '@/lib/pointer';
import {
  DURATION,
  EASE_OUT,
  fadeIn,
  fadeOut,
  KEYFRAME_EASE_EXIT,
  KEYFRAME_EASE_OUT,
} from '@/lib/motion';

import { sheetScrollMetrics } from './metrics';
import { SheetCloseContext } from './context';
import { SheetDismissHeader } from './header';

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  /** Focuses the first text field on desktop web. Without it, the sheet focuses its first control. */
  autoFocus?: boolean;
}

const FIELD = 'input, textarea';
const CONTROL = '[tabindex="0"]';

/**
 * Moves focus into the sheet on `animationstart`, because focus on a web modal
 * that is still entering is dropped (docs/solutions/web-sheet-autofocus-dropped.md).
 * Stops once focus lands, so a later child animation can't pull focus back.
 */
function focusOnReveal(view: ViewInstance | null, selector: string) {
  const overlay = view as unknown as HTMLElement | null;
  if (overlay == null) return;

  function stop() {
    overlay?.removeEventListener('animationstart', focusTarget);
  }
  function focusTarget() {
    const target = overlay?.querySelector<HTMLElement>(selector);
    if (target == null) return stop();
    target.focus();
    if (document.activeElement === target) stop();
  }

  overlay.addEventListener('animationstart', focusTarget);
  return stop;
}

/** A touch browser drops the keyboard for focus it didn't start, so it gets the first control. */
function focusFieldOnReveal(view: ViewInstance | null) {
  return focusOnReveal(view, hasCoarsePointer() ? CONTROL : FIELD);
}

function focusControlOnReveal(view: ViewInstance | null) {
  return focusOnReveal(view, CONTROL);
}

const EXIT_MS = DURATION.exit;

/** Presets instead of custom `Keyframe`: Reanimated web pins custom-Keyframe rects, sinking the panel behind mobile keyboards (docs/solutions/reanimated-web-keyframe-pins-position.md). */
const panelEntering = FadeInDown.duration(DURATION.enter).easing(KEYFRAME_EASE_OUT);
const panelExiting = FadeOutDown.duration(EXIT_MS).easing(KEYFRAME_EASE_EXIT);

const fadingIn = fadeIn(DURATION.enter);
const fadingOut = fadeOut(EXIT_MS);

const MAX_SHEET_FRACTION = 0.9;

const PANEL_BORDER = 2;

function SheetPanel({ children, reduceMotion }: { children: ReactNode; reduceMotion: boolean }) {
  const maxHeight = Math.round(useWindowDimensions().height * MAX_SHEET_FRACTION);
  const [contentHeight, setContentHeight] = useState<number | null>(null);
  const { height } = sheetScrollMetrics(
    contentHeight == null ? null : contentHeight + PANEL_BORDER,
    maxHeight,
  );

  return (
    <AnimatedView
      className="w-full max-w-xl self-center max-h-9/10 bg-surface border border-border rounded-t-3xl overflow-hidden"
      style={{
        height,
        transitionProperty: 'height',
        transitionDuration: reduceMotion ? 0 : DURATION.swap,
        transitionTimingFunction: EASE_OUT,
      }}
    >
      <ScrollView
        className="flex-1"
        contentContainerClassName="p-6 pb-12"
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={(_width, contentSize) => setContentHeight(Math.ceil(contentSize))}
      >
        <RailFadeColor value="--color-surface">{children}</RailFadeColor>
      </ScrollView>
    </AnimatedView>
  );
}

export function Sheet({ open, onClose, children, autoFocus }: SheetProps) {
  const [mounted, setMounted] = useState(open);
  const reduceMotion = useReducedMotion();

  if (open && !mounted) setMounted(true);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setMounted(false), EXIT_MS);
    return () => clearTimeout(timer);
  }, [open]);

  if (!mounted) return null;

  return (
    <Modal animationType="none" onRequestClose={onClose} transparent visible>
      <View
        className="flex-1 justify-end"
        ref={open ? (autoFocus ? focusFieldOnReveal : focusControlOnReveal) : undefined}
      >
        {open && (
          <>
            <AnimatedView
              className="absolute inset-0 bg-scrim"
              entering={fadingIn}
              exiting={fadingOut}
            />
            {/* `box-none` doesn't survive Reanimated `AnimatedView` on web, so the scrim close target lives inside this wrapper below the panel. */}
            <AnimatedView
              className="flex-1 justify-end"
              entering={reduceMotion ? fadingIn : panelEntering}
              exiting={reduceMotion ? fadingOut : panelExiting}
            >
              {/* Not a button: react-native-web's focus trap focuses any element
                  with a tabindex, so a full-screen target would take focus on open
                  and on Tab wrap. The header's Close and Escape cover keyboards. */}
              <View
                className="absolute inset-0"
                onResponderRelease={onClose}
                onStartShouldSetResponder={() => true}
              />
              <SheetCloseContext.Provider value={onClose}>
                <SheetPanel reduceMotion={reduceMotion}>{children}</SheetPanel>
              </SheetCloseContext.Provider>
            </AnimatedView>
          </>
        )}
      </View>
    </Modal>
  );
}

Sheet.Header = SheetDismissHeader;

export function SheetProvider({ children }: { children: ReactNode }) {
  return children;
}
