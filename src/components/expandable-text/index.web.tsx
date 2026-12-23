import { useRef, useState } from 'react';
import { Text, View, type ViewInstance } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { AnimatedView } from '@/components/animated-view';
import { DisclosureChevron } from '@/components/disclosure-chevron';
import { MarkdownText } from '@/components/markdown-text';
import { PressableCard } from '@/components/pressable-card';
import { cn } from '@/lib/cn';
import { DURATION, EASE_IN_OUT } from '@/lib/motion';

import { ExpandableTextSkeleton } from './skeleton';

const LINE_HEIGHT = 26;

/** Browsers lay out overflowing children at full height inside a clipped parent, unlike native (see index.tsx). */
export function ExpandableText({
  text,
  markdown,
  title = 'Overview',
  lines = 2,
  className,
}: {
  text: string;
  markdown?: string;
  title?: string;
  lines?: number;
  className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [fullHeight, setFullHeight] = useState(0);
  const reduceMotion = useReducedMotion();
  const measured = fullHeight > 0;
  const collapsed = measured ? Math.min(lines * LINE_HEIGHT, fullHeight) : lines * LINE_HEIGHT;
  const expandable = fullHeight > collapsed + 1;
  const body = useRef<ViewInstance>(null);
  const fromPointer = useRef(false);
  function toggle() {
    const pointer = fromPointer.current;
    fromPointer.current = false;
    if (pointer) {
      const selection = window.getSelection();
      const node = body.current as unknown as HTMLElement | null;
      if (
        selection?.isCollapsed === false &&
        (node?.contains(selection.anchorNode) === true ||
          node?.contains(selection.focusNode) === true)
      ) {
        return;
      }
    }
    setExpanded(!expanded);
  }

  return (
    <PressableCard
      accessibilityState={{ expanded }}
      className={cn('mb-6', className)}
      disabled={!expandable}
      onKeyDownCapture={() => {
        fromPointer.current = false;
      }}
      onPointerDown={() => {
        fromPointer.current = true;
      }}
      onPress={toggle}
      pressBehavior="immediate"
    >
      <PressableCard.Surface>
        <View className="flex-row items-center justify-between mb-1.5">
          <Text className="text-foreground font-sans-semibold text-base">{title}</Text>
          {expandable && <DisclosureChevron open={expanded} size={18} />}
        </View>
        <AnimatedView
          className="overflow-hidden"
          style={{
            ...(measured ? { height: expanded ? fullHeight : collapsed } : { maxHeight: collapsed }),
            ...(reduceMotion
              ? null
              : {
                  transitionProperty: 'height',
                  transitionDuration: DURATION.toggle,
                  transitionTimingFunction: EASE_IN_OUT,
                }),
          }}
        >
          <View
            onLayout={(event) => setFullHeight(event.nativeEvent.layout.height)}
            ref={body}
          >
            {markdown == null ? (
              <Text className="text-foreground font-sans text-base leading-relaxed" selectable>
                {text}
              </Text>
            ) : (
              <MarkdownText text={markdown} />
            )}
          </View>
        </AnimatedView>
      </PressableCard.Surface>
    </PressableCard>
  );
}

ExpandableText.Skeleton = ExpandableTextSkeleton;
