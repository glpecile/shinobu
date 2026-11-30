import { createContext, useContext, useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';

import { Collapse } from '@/components/collapse';
import { DisclosureChevron } from '@/components/disclosure-chevron';
import { PresstableOpacity } from '@/components/presstable';

const CollapsibleContext = createContext<{ open: boolean; toggle: () => void }>({
  open: false,
  toggle: () => {},
});

/** A bordered disclosure: `Collapsible.Title` toggles `Collapsible.Content`. Starts closed. */
export function Collapsible({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <CollapsibleContext.Provider value={{ open, toggle: () => setOpen(!open) }}>
      <View className="border border-border rounded-lg">{children}</View>
    </CollapsibleContext.Provider>
  );
}

function CollapsibleTitle({ children }: { children: ReactNode }) {
  const { open, toggle } = useContext(CollapsibleContext);

  return (
    <PresstableOpacity
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      className="flex-row items-center gap-2 px-4 py-3"
      onPress={toggle}
      pressBehavior="immediate"
    >
      <DisclosureChevron from="forward" open={open} size={16} />
      <Text className="text-foreground font-sans-semibold text-sm flex-1">{children}</Text>
    </PresstableOpacity>
  );
}

function CollapsibleContent({ children }: { children: ReactNode }) {
  const { open } = useContext(CollapsibleContext);

  return (
    <Collapse open={open}>
      <View className="px-4 pb-4">{children}</View>
    </Collapse>
  );
}

Collapsible.Title = CollapsibleTitle;
Collapsible.Content = CollapsibleContent;
