/**
 * Every `--color-*` token declared in `src/global.css`, with the role to pick
 * it for. `tokens.test.ts` keeps the two in sync. A new role is a token in
 * both blocks of `global.css` and an entry here.
 */
const THEME_COLOR_ROLES = {
  '--color-background': 'The screen behind everything.',
  '--color-surface': 'Anything raised on background: cards, fields, sheets, poster placeholders.',
  '--color-foreground': 'Body text and glyphs.',
  '--color-muted':
    'Secondary text: meta lines, captions, placeholders, disabled labels. Never a paragraph of body copy.',
  '--color-border': 'Control outlines (quiet buttons, fields) and dividers.',
  '--color-hairline': 'The edge around a poster, still, or nested card.',
  '--color-scrim': 'The dark layer under text on an image, or a sheet backdrop.',
  '--color-on-scrim': 'Text on scrim, and text over a poster gradient.',
  '--color-accent': 'A selected toggle, the caret, small marks. Never a filled button or small text.',
  '--color-accent-foreground': 'Text and glyphs on a solid accent fill.',
  '--color-accent-tonal':
    'A soft red background: an accent badge, a selected labelled toggle, an error toast.',
  '--color-accent-on-tonal': 'Text on accent-tonal, and error text.',
  '--color-accent-text': 'Red text under 24px on background or surface: links, small labels.',
  '--color-series-1': 'The first category of a data series (the diary month mix: movies).',
  '--color-series-2': 'The second category. One hue with series-1, each step toward foreground.',
  '--color-series-3': 'The third category.',
  '--color-series-4': 'The fourth category.',
  // oxlint-disable-next-line shinobu/log-color-only -- the token registry, not a fill.
  '--color-log': 'The log action and its confirm and retry, nothing else.',
  // oxlint-disable-next-line shinobu/log-color-only -- the token registry, not a fill.
  '--color-log-foreground': 'Text and glyphs on log.',
  '--color-success': 'A confirmed write: its glyph or text.',
  '--color-success-tonal': 'The soft background of a confirmed write.',
  '--color-toast-shadow': 'The shadow of toasts and web tooltips only.',
  '--color-toast-surface': 'Toasts and web tooltips only.',
  '--color-logo-tile': 'The light tile behind a TMDB company logo, in both themes.',
  '--color-preview-light': 'Theme picker preview swatch only.',
  '--color-preview-light-ink': 'Theme picker preview swatch only.',
  '--color-preview-light-line': 'Theme picker preview swatch only.',
  '--color-preview-dark': 'Theme picker preview swatch only.',
  '--color-preview-dark-ink': 'Theme picker preview swatch only.',
  '--color-preview-dark-line': 'Theme picker preview swatch only.',
} as const;

export type ThemeColorToken = keyof typeof THEME_COLOR_ROLES;

export const THEME_COLOR_TOKENS: readonly ThemeColorToken[] = Object.keys(
  THEME_COLOR_ROLES,
) as ThemeColorToken[];
