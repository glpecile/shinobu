# Shinobu design system

Read this file before you add or restyle UI. Lint (`design-system/*`,
`shinobu/*`) and the component types enforce tokens, variants, wrappers and
class rules; this file holds the choices they can't make. Dark is the designed
mode, but light must render correctly.

## Color roles

Colors are role tokens in `src/global.css`. Pick one by the role written beside
it in `src/lib/theme-color/tokens.ts`. A color passed as a string goes through
`useThemeColor` with a `ThemeColorToken`.

## Type

Use the role's component, not its classes: `SheetHeader.Title` /
`CenteredNotice.Title`, `Section.Title`, `ScrolledTitle.Bar`, `Eyebrow`,
`FieldLabel`, `MetaLine`. Body is plain `Text` (`font-sans text-sm
text-foreground`), a caption `font-sans text-xs text-muted`. Never pair
`font-bold` or `font-semibold` with a custom font; add a weight token.

## Pick a component

| You need | Use |
|---|---|
| An action | `Button` |
| A floating action | `Fab` |
| A row that navigates or has a subtitle | `ActionableRow` |
| A tappable card | `PressableCard` |
| A short horizontal row | `Rail` |
| A loading block | `Skeleton` inside `SuspenseSection`; row blocks take `delay={staggerDelay(index)}` |
| A full-screen empty or error state | `CenteredNotice` |
| A two-to-four way choice | `SegmentedControl` |
| Text that changes from user state | `MorphText` (not static or constantly changing text) |

A skeleton keeps the resolved layout's frame. A mutation shows progress on its
trigger through `loading`, not in an added row.

## Button

| Variant | Use it for | Count per view |
|---|---|---|
| `log` | Logging, and its confirm and retry. | Any |
| `primary` (default) | The one main action of a sheet step or a notice. | At most one per sheet step or notice. |
| `quiet` | Every other framed action. Most buttons are `quiet`. | Any |
| `ghost` | A frameless action in a dense row, header, or toolbar, usually `iconOnly`. | Any |

A toggle is `quiet` or `ghost` with `pressed`. A destructive action is `quiet`
with `trash-outline`, and its confirm step is `primary` with `trash-outline`.
Never make it red. An action that awaits passes `loading`; a label that changes
from user state uses `morphLabel`. When the button lacks a shape you need, add
a prop to it.

## Layout

- Every visible heading, control, and status line earns its space. Don't
  render something because an API exposes it, don't repeat context the screen
  already shows, and give each intent one control.
- Prefer Uniwind's `ios:`, `android:`, and `web:` variants over splitting a
  component just to vary its classes.
