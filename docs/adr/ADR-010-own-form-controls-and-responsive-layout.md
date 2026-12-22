# ADR-010: BugRail draws its own form controls and has three layouts

## Status

Accepted (2026-12-22). Extends [ADR-008](ADR-008-dermaesthetics-design-system.md).

## Date

2026-12-22

## Context

Dropdowns, date pickers, suggestion lists, colour and number inputs, tooltips, validation messages, confirm boxes and scrollbars were the browser's own. They looked different on every device and ignored the theme. The layout was made for a desktop: a phone got the full menu above the page and tables that scrolled sideways.

## Decision

- `web/components/controls.tsx` holds the controls: `Select`, `Combo`, `DateField`, `NumberField`, `ColorField`, `SearchField`, `FileButton`, plus `tip()` for hints. No dependency was added.
- `Select` takes the same `<option>` children as the native tag, and every control calls `onChange({ target: { value } })`, so a screen reads the same with either.
- Popups use the Popover API. They sit in the top layer, so dialogs and scrolling tables do not clip them, and the browser closes them on Escape or a click elsewhere.
- Checkboxes, `<details>` and `<dialog>` stay native elements with our styling, which keeps their keyboard and screen reader behaviour.
- One listener in `Bubbles` replaces the browser's validation messages for every form, so forms keep using `required` and `type="email"`.
- Three layouts in `web/app/styles/controls.css`: phone up to 640px, tablet up to 1023px, desktop from 1024px. Below 1024px the menu is a drawer. On a phone, tables become cards, popups and dialogs open from the bottom, filters fold behind one button and the board is swiped. Touch screens get targets of about 44px.
- The role matrix keeps its columns on a phone and scrolls sideways, because it is read across.

## Alternatives Considered

### A component library (Radix, React Aria)
Well tested, but adds a dependency and a second styling system for seven controls. Reconsider if menus or nested popups grow more complex.

### Styling the native `<select>` (`appearance: base-select`)
Not available in Safari and Firefox. Rejected for now.

## Consequences

- New screens use these controls, not `<select>`, `<input type="date">`, `title=` or `alert()`.
- A table goes inside `TableScroll`, which copies each column title onto its cells for the card layout.
- Needs a browser with the Popover API: Chrome 114, Safari 17 or Firefox 125, or newer.
- Browser tests pick an option by pressing `[data-control="Label"]` and then `[data-option="value"]`; `selectOption` does not work.
- Rewind is generated from its own design file with a fixed desktop width. It gets the new scrollbars only.
