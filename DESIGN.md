# Decision Arena design

A measuring instrument, not a marketing dashboard. It should read like a printed lab report: black on white (or white on black), thin rules, big numbers, nothing decorative.

## Color

Three colors only.

| token | light | dark | used for |
|---|---|---|---|
| ink | `#0a0a0a` | `#f5f5f5` | text, rules, primary buttons, filled shapes |
| paper | `#ffffff` | `#0a0a0a` | background |
| red | `#d70015` | `#ff453a` | **the one thing to look at**: the winner of each metric, the active page, the Start button |

Greys are ink at lower opacity, never a new hue. There is no green: a correct answer is ink with a check, a wrong one is grey and struck through, an error is a dashed outline. Red never means "wrong".

## Shape

- Square corners (2px at most). No shadows, no blur, no glow, no gradients.
- Sections are separated by a 2px ink rule with the heading on it, not boxed in floating cards. Boxes only for things you act on: inputs, buttons, the editor.
- Decision models are **filled** marks (■ ◆), LLMs are **hollow** marks (○), so the two never depend on color.

## Type

Helvetica Neue / Arial, Vazirmatn for Persian. Big tight headings, sentence case, no letter-spaced uppercase labels. Numbers use tabular figures of the same face. Monospace only for literal values: option keys, model ids, file names.

## Motion

Hover and focus states only, 120ms. Nothing loops except the live-run indicator while a run is actually running.
