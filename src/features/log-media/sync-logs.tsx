import { useState } from 'react';
import { Text, View } from 'react-native';

import { PresstableOpacity } from '@/components/presstable';
import { ProviderIcon } from '@/components/provider-icon';
import { SectionEnter } from '@/components/section-enter';
import { haptics } from '@/lib/haptics';
import { useWindowDimensions } from '@/lib/window-dimensions';
import type { NormalizedMediaItem } from '@/types/media';
import { missingLine, targetsOf } from './sync-copy';
import { SyncLogsSheet } from './sync-logs-sheet';
import { useLogGapsQuery } from './use-log-gaps';

/** A line that names the trackers with a proven missing log. It opens the sync sheet. */
export function SyncLogs({ item }: { item: NormalizedMediaItem }) {
  const gaps = useLogGapsQuery(item).data?.gaps ?? [];
  const [opened, setOpened] = useState<{ session: number; open: boolean } | null>(null);
  const close = () => setOpened((current) => current && { ...current, open: false });
  const targets = targetsOf(gaps);
  const line = missingLine(gaps);
  const { fontScale } = useWindowDimensions();

  return (
    <>
      {targets.length > 0 && (
        <SectionEnter className="mt-1 self-start max-w-full">
          <PresstableOpacity
            accessibilityHint="Opens a sheet to copy the log"
            accessibilityLabel={`${line}. Sync`}
            accessibilityRole="button"
            className="flex-row items-start gap-1.5 py-0.5"
            hitSlop={{ top: 10, bottom: 12, right: 12 }}
            onPress={() => {
              haptics.selection();
              setOpened({ session: (opened?.session ?? 0) + 1, open: true });
            }}
          >
            <View className="flex-row items-center gap-1.5" style={{ height: 20 * fontScale }}>
              {targets.map((id) => (
                <ProviderIcon id={id} key={id} size={13} />
              ))}
            </View>
            <Text className="shrink text-muted font-sans text-sm tabular-nums">
              {targets.length === 1
                ? `${line} · `
                : `${gaps[0].episode == null ? 'Missing log' : 'Missing episodes'} · `}
              <Text className="text-foreground font-sans-semibold">Sync</Text>
            </Text>
          </PresstableOpacity>
        </SectionEnter>
      )}
      {opened != null && (
        <SyncLogsSheet
          gaps={gaps}
          item={item}
          key={opened.session}
          onClose={close}
          open={opened.open}
        />
      )}
    </>
  );
}
