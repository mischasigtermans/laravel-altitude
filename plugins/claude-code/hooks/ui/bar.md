# Default bar

The bar every UI change meets when neither the project (`.ai/guidelines/ui.md`) nor the user (`~/.config/altitude/ui.md`) sets one. It holds whether or not the ask mentioned it.

## Layout

- **Mobile-first.** Base classes are the phone layout; `sm:`, `md:` and `lg:` add the wider ones. Nothing runs wider than the viewport: no fixed widths, tables scroll sideways, a flex child that shrinks gets `min-w-0`, icons and avatars get `shrink-0`. Body copy stays at `text-base` on a phone. Touch targets are 48px or more.
- **Dark variants.** When the project uses `dark:` anywhere, every element you add gets one.
- **The project's parts first.** Its components, tokens and spacing scale come before anything new. Look in its component catalogue and its component library before you build a component.

## Flux projects

- **Flux's controls, never the browser's.** `flux:date-picker`, `flux:time-picker`, `flux:select variant="listbox"` or `combobox` (a plain `flux:select` renders a native `<select>`), `flux:checkbox`, `flux:radio`, `flux:switch`. This covers the views already there: the change that brings Flux in converts every native control, `<details>` to `flux:accordion` included, until a grep for `<input`, `<select`, `<textarea`, `<button` and `<details` finds nothing.
- **The docs before a class.** Read the component's page in the Flux docs before you style it; the documented composition beats a class. A link inside text is `flux:link` within `flux:text`, so it takes the text's size and colour. A size class on the link fixes the wrong thing.
- **The dark variant line.** `app.css` holds `@custom-variant dark (&:where(.dark, .dark *));`, from Flux's install steps. Without it Flux's `dark:` follows the operating system while `@fluxAppearance` and the project's tokens follow the appearance the user picked, and the two clash. Test dark mode with the system and the picked appearance set opposite, both ways round, never only with both dark.

## Pages and components

- **A page holds up as a page,** not merely renders. A run of sections in one shape (heading, lede, list) is unfinished, and so is a hero carrying a paragraph. Give the page rhythm: bands, figures, splits, a scene or artwork where the project has them. The hero is one title, one short lede and its actions.
- **Every state, not the happy path.** Check each branch an interactive component has (found, not found, ineligible, empty, error), each long option text, open and closed. Zoomed in: fields in one row share a baseline, nothing covers a close button, every label fits its control.
- **Buttons name the act.** No arrow on any button, primary call to action included: no `→` in the label, no trailing arrow icon. An icon on a button says what it does (download, add) and never decorates.
- **Each thing said once.** No label above a title that names the same thing, no badges repeating the copy, a column's label once in its header instead of on every row, no icon set in a decorative circle or square. A block that needs a label, a title and badges before it makes sense has the wrong layout: change the layout, not the labels.
- **Long copy gets a layout.** Copy handed over as one long paragraph becomes a headline, a lede and its lists as facets, all in the giver's words. Never set a 50-word sentence as the h1.

## Checking it

- **Fresh assets.** Build the assets before anyone looks. A page served from a stale build renders unstyled.
- **Screenshots at two widths, in two engines.** Full-page screenshots of every screen the change reaches, at 390px and at desktop width, in Chromium and in WebKit (Playwright's `webkit`). Safari and every iOS browser run WebKit, and it differs where Chromium looks fine: an `aspect-ratio` box with `overflow: hidden`, for one, grows to fit its content in WebKit. A change to a shared component reaches every screen that uses it.
- **Read them as a designer.** Edges and baselines line up. A list or table inside a card runs to the card's edges with no inset of its own, and its last row has no bottom border. An alert is never a coloured left border on a tint.
