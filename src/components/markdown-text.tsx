// oxlint-disable-next-line no-restricted-imports -- this wrapper owns Markdown typography and link policy.
import { EnrichedMarkdownText } from 'react-native-enriched-markdown';

import { MarkdownLinks } from '@/components/markdown-links';
import { httpUrl } from '@/components/markdown-links/http-url';
import { openExternalUrl } from '@/lib/open-external-url';
import { useThemeColor } from '@/lib/theme-color';

export function MarkdownText({ text, numberOfLines }: { text: string; numberOfLines?: number }) {
  const foreground = useThemeColor('--color-foreground');
  const muted = useThemeColor('--color-muted');
  const surface = useThemeColor('--color-surface');
  const border = useThemeColor('--color-border');
  const paragraph = {
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    lineHeight: 26,
    color: foreground,
    marginTop: 0,
    marginBottom: 0,
  };
  const heading = { ...paragraph, fontFamily: 'Inter_600SemiBold' };

  return (
    <MarkdownLinks>
      <EnrichedMarkdownText
        // On web a `<button>` ancestor, such as PressableCard, centers the plain `<p>`s it renders.
        containerStyle={{ textAlign: 'start', userSelect: 'text' }}
        enableLinkPreview={false}
        markdown={text}
        markdownStyle={{
          paragraph,
          h1: heading,
          h2: heading,
          h3: heading,
          h4: heading,
          h5: heading,
          h6: heading,
          strong: { fontFamily: 'Inter_600SemiBold', fontWeight: 'normal' },
          em: { fontFamily: 'Inter_400Regular_Italic', fontStyle: 'normal' },
          link: { color: foreground, underline: true },
          list: { ...paragraph, bulletColor: muted, markerColor: muted },
          blockquote: { ...paragraph, borderColor: border, backgroundColor: surface },
          code: { color: foreground, backgroundColor: surface },
          codeBlock: { ...paragraph, backgroundColor: surface, borderColor: border },
          thematicBreak: { color: border },
        }}
        md4cFlags={{ latexMath: false, hardSoftBreaks: true, preserveBlankLines: true }}
        numberOfLines={numberOfLines}
        onLinkPress={({ url: target }) => {
          const url = httpUrl(target);
          if (url != null) void openExternalUrl(url);
        }}
        selectable
      />
    </MarkdownLinks>
  );
}
