# Shinobu design system

If this file and the code disagree, the lint rules and types win, and this
file is the bug. A rule that lint or types can check moves there.

## Tokens

Colors are role tokens in `src/global.css`, declared for light and dark. Each
token's role is in `src/lib/theme-color/tokens.ts`. Pick a token by its role
there. A color passed as a string, such as to an icon or spinner, goes through
`useThemeColor` from `@/lib/theme-color` with a `ThemeColorToken`.

```tsx
// Correct: the role token.
<View className="rounded-lg border border-hairline" />
// Incorrect: an alpha guess on another role. Lint rejects it.
<View className="rounded-lg border border-border/50" />
```

## Typography

Titles use Space Grotesk (`font-display`). Body text uses Inter (`font-sans`,
`font-sans-semibold`). Each role below is a shared component. Use the
component, not its classes.

| Role | Component | Classes it applies |
|---|---|---|
| Sheet title | `SheetHeader.Title` | `font-display text-2xl text-foreground web:text-balance` |
| Notice title | `CenteredNotice.Title` | The sheet title classes, plus `text-center max-w-full web:wrap-anywhere` |
| Section title | `Section.Title` | `font-display text-xl text-foreground web:text-balance` |
| Compact header title | `ScrolledTitle.Bar` | `font-display text-lg text-foreground` |
| Overline | `Eyebrow` | `font-sans-semibold text-xs uppercase tracking-wider` |
| Field label | `FieldLabel` | `text-foreground font-sans-semibold text-sm` |
| Secondary line | `MetaLine` | `text-muted font-sans text-sm` |
| Body | plain `Text` | `font-sans text-sm text-foreground` |
| Caption | plain `Text` | `font-sans text-xs text-muted` |

Sizes off the Tailwind scale are theme tokens: `text-2xs` (10px) for micro
labels, `text-row-meta` (13px) and `text-row-title` (15px) for dense rows, and
`text-input` (16px) for text fields.

React Native does not synthesize weights. Never pair `font-bold` or
`font-semibold` with a custom font. Add a weight token instead. The 忍 kanji
uses the OS font on purpose.

```tsx
// Correct: the shared component owns the type.
<Section>
  <Section.Header>
    <Section.Title>Cast</Section.Title>
  </Section.Header>
</Section>
// Incorrect: a hand-written section heading.
<Text className="font-display text-xl">Cast</Text>
```

## Pick a component

| You need | Use | Not |
|---|---|---|
| An action | `Button` | A pressable with `Text` |
| A floating action | `Fab` | A sized or reshaped `Button` |
| A media item row with actions | `ActionableRow` | A `Button` |
| A tappable card | `PressableCard` | A `View` with `onPress` |
| A short horizontal row | `Rail` | A horizontal `ScrollView` |
| A data list | `List` | `FlatList`, or `ScrollView` with `map` |
| A modal | `Sheet` | `Modal`, `@expo/ui` `BottomSheet`, `@gorhom/bottom-sheet` (native-only, and web needs the Modal fallback) |
| A loading block | `Skeleton` inside `SuspenseSection` | `if (isLoading)` |
| A full-screen empty or error state | `CenteredNotice` | A hand-built centered `View` |
| Text input | `TextField`, `SearchField` | A bare `TextInput` |
| An error under a field or button | `FieldError`, and its `id` as the field's `errorId` | `Text` in `text-accent` |
| A two-to-four way choice | `SegmentedControl` | A row of `Button`s |
| An image | `Image` from `@/components/image` | React Native `Image` |
| Text that changes from user state, like a progress count | `MorphText` | `Text`. Static text and text that changes constantly stay `Text`. |

## Button

Buttons are `components/button`. Pick the variant by the role of the action.

| Variant | Use it for | Count per view |
|---|---|---|
| `log` | Logging, and its confirm and retry. Lint allows it only on log paths. | Any |
| `primary` (default) | The one main action of a sheet step or a notice: confirm, save, open settings. | At most one per sheet step or notice. |
| `quiet` | Every other framed action: secondary actions, a destructive entry point, a toggle. Most buttons are `quiet`. | Any |
| `ghost` | A frameless action in a dense row, header, or toolbar, usually `iconOnly`. | Any |

A toggle is `quiet` or `ghost` with `pressed`. A destructive action is `quiet` with `trash-outline`.
Its confirm step is `primary` with `trash-outline`. Never make it red.

```tsx
// Correct: a quiet entry point, then a primary confirm.
<Button icon={<Button.Icon name="trash-outline" />} label="Delete list" onPress={openConfirm} variant="quiet" />
<Button icon={<Button.Icon name="trash-outline" />} label="Delete list" onPress={confirmDelete} />
// Incorrect: a variant that does not exist.
<Button icon={<Button.Icon name="trash-outline" />} label="Delete list" onPress={openConfirm} variant="destructive" />
```

```tsx
// Correct: a toggle is a quiet button with pressed (LikeButton wraps it).
<LikeButton label="Like" liked={liked} onChange={setLiked} />
// Incorrect: an accent variant for the selected state.
<Button icon={<Button.Icon name="heart" />} iconOnly label="Like" onPress={toggleLike} pressed={liked} variant="accent" />
```

- Every button except Disconnect has an `icon` from the list in
  `Button.Icon`'s docblock.
- An action that awaits passes `loading`.
- A label that changes from user state uses `morphLabel`.
- When the button lacks a shape you need, add a prop to it.
- Cards, rows that navigate, and rows with a subtitle stay their own pressable.

## Interaction and layout

- Every visible heading, control, and status line earns its space. Do not render
  something because a provider or API exposes it. Do not repeat context the
  screen already shows. Give each intent one control.
- Disclosures use `pressBehavior="immediate"` on `PresstableOpacity`,
  `PresstableScale`, `PressableCard`, or `ActionableRow`, so every press toggles.
  Other actions default to `prevent-repeat`, which drops repeat presses within
  500 ms. `shinobu/immediate-disclosures` enforces this for expanded
  accessibility states.
- Prefer Uniwind's `ios:`, `android:`, and `web:` variants for platform
  styling. Use platform files only when the implementation differs or a
  native-only import requires them. Do not split a component just to vary its
  classes.
- Never size or stretch a `Fab` through `className`.

## Color rules

- `accent` is `#DC2626` in both themes.
- Red text under 24px, such as a link, is `accent-text`. It keeps 4.5:1 on
  `background` and `surface`.
- Solid red (`#DC2625`, `--color-log`) is only for the `log` Button variant.
  Keep the red loading logo and the softer red tints.
- Dark is the designed mode, but light must render correctly.
- A color composed on web, like `${background}00`, reads `useCSSVariable`, since
  `useThemeColor` returns `var(--token)` there. Comment it and lint-disable that
  line.
