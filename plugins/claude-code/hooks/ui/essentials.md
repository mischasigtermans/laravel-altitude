# Essentials

What UI edits most often miss. Plain CSS, utility class in brackets.

- Headings: `text-wrap: balance` (`text-balance`). Body copy: `text-wrap: pretty` (`text-pretty`).
- Numbers that line up (prices): `font-variant-numeric: tabular-nums` (`tabular-nums`).
- Images: `outline: 1px solid rgba(0,0,0,.1); outline-offset: -1px`, white at .1 in dark (`outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10`).
- A surface with a `box-shadow` has no `border`.
- Animate `transform` and `opacity` only, never layout (`margin`, `height`). No `transition: all` (`transition-all`), no `ease-in`, 300ms or less, with a `prefers-reduced-motion` alternative (`motion-reduce:`).
- Anything tappable has `min-height: 48px` (`min-h-12`), or a pseudo-element grows its hit area to 48px.

The rest: the `ui` skill, for surfaces, type, states and motion.
