import { use } from 'react';
import { Text, View } from 'react-native';

import { Eyebrow } from '@/components/eyebrow';
import { PresstableOpacity } from '@/components/presstable';
import { Sheet } from '@/components/sheet';
import { SheetTitleIdContext } from '@/components/sheet/context';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';

function YearHeading() {
  return (
    <Eyebrow nativeID={use(SheetTitleIdContext)} role="heading">
      Jump to year
    </Eyebrow>
  );
}

export function YearSheet({
  open,
  onClose,
  value,
  min,
  max,
  onSelect,
}: {
  open: boolean;
  onClose: () => void;
  value: number;
  min: number;
  max: number;
  onSelect: (year: number) => void;
}) {
  const years = Array.from({ length: max - min + 1 }, (_, index) => max - index);

  return (
    <Sheet onClose={onClose} open={open}>
      <Sheet.Header className="items-center mb-3">
        <YearHeading />
      </Sheet.Header>
      <View className="grid grid-cols-4 gap-2">
        {years.map((year) => {
          const selected = year === value;
          return (
            <PresstableOpacity
              accessibilityRole="button"
              accessibilityState={{ selected }}
              className={cn(
                'py-2.5 items-center rounded-lg border border-border',
                selected && 'bg-foreground border-foreground',
              )}
              key={year}
              onPress={() => {
                haptics.selection();
                onSelect(year);
              }}
            >
              <Text
                className={cn(
                  'font-sans text-base text-foreground tabular-nums',
                  selected && 'text-background',
                )}
              >
                {year}
              </Text>
            </PresstableOpacity>
          );
        })}
      </View>
    </Sheet>
  );
}
