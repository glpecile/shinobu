import { setStringAsync } from 'expo-clipboard';
import { useState, type ReactNode } from 'react';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { PresstableOpacity } from '@/components/presstable';
import { Sheet } from '@/components/sheet';
import { SheetHeader } from '@/components/sheet-header';
import { toast } from '@/lib/toast';
import type { NormalizedMediaItem } from '@/types/media';

interface CopySubject {
  alternates?: string[];
  title: string;
  tmdbId?: number;
  year?: number | null;
}

export function alternateTitles(item: NormalizedMediaItem): string[] {
  const seen = new Set([item.title.toLowerCase()]);
  const shown: string[] = [];
  for (const candidate of [item.titles?.english, item.titles?.romaji, item.titles?.native]) {
    if (candidate == null || candidate === '' || seen.has(candidate.toLowerCase())) continue;
    seen.add(candidate.toLowerCase());
    shown.push(candidate);
  }
  return shown;
}

function titleChoice(text: string) {
  return { label: `Copy “${text}”`, text };
}

function copyChoices({ alternates = [], title, tmdbId, year }: CopySubject) {
  const plainTitle = title
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [
    ...[title, ...(year != null ? [`${title} (${year})`, `${plainTitle} ${year}`] : [])].map(
      titleChoice,
    ),
    ...(tmdbId != null ? [{ label: `Copy TMDB ID (${tmdbId})`, text: String(tmdbId) }] : []),
    ...alternates.map(titleChoice),
  ];
}

async function copy(text: string) {
  if (await setStringAsync(text)) toast.success('Copied', text);
  else toast.error('Couldn’t copy', 'Your browser blocked clipboard access.');
}

export function CopyTitleOptions({
  onClose,
  onCopied,
  ...subject
}: CopySubject & {
  onClose?: () => void;
  onCopied: () => void;
}) {
  return (
    <>
      <Sheet.Header onClose={onClose}>
        <SheetHeader.Title numberOfLines={2}>{subject.title}</SheetHeader.Title>
      </Sheet.Header>
      <View className="mt-5 gap-2">
        {copyChoices(subject).map((choice) => (
          <Button
            icon={<Button.Icon name="copy-outline" />}
            key={choice.label}
            label={choice.label}
            onPress={() => {
              onCopied();
              void copy(choice.text);
            }}
            variant="quiet"
          />
        ))}
      </View>
    </>
  );
}

/** `children` replaces the page-title text. */
export function CopyTitle({
  children,
  className,
  onCopied,
  ...subject
}: CopySubject & { children?: ReactNode; className?: string; onCopied?: () => void }) {
  const [open, setOpen] = useState(false);
  const single = copyChoices(subject).length === 1;
  const copied = () => {
    setOpen(false);
    onCopied?.();
  };

  return (
    <>
      <PresstableOpacity
        accessibilityHint={single ? 'Copies it' : 'Opens copy options'}
        accessibilityRole="button"
        className={className}
        onPress={() => {
          if (!single) return setOpen(true);
          copied();
          void copy(subject.title);
        }}
      >
        {children ?? (
          <Text className="text-2xl xs:text-3xl font-display text-foreground web:text-balance">
            {subject.title}
          </Text>
        )}
      </PresstableOpacity>
      {!single && (
        <Sheet onClose={() => setOpen(false)} open={open}>
          <CopyTitleOptions {...subject} onCopied={copied} />
        </Sheet>
      )}
    </>
  );
}
