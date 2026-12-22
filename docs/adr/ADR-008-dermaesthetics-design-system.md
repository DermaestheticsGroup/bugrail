# ADR-008: Build the screens on the Dermaesthetics design system

## Status

Accepted (2026-12-22)

## Date

2026-12-22

## Context

`web/` already used the design system's colours and spacing, but its screens were plain HTML controls with English text. The design system package (`DermaestheticsDS`) ships CSS, tokens and React components meant for mobile-sized screens, and has light surfaces only.

## Decision

- `web/components/ds.tsx` holds the few pieces the screens need (badge, tabs, dialog, confirmation sheet, toast, avatar, stat card), written with the design system's class names and tokens. `web/app/styles/ds.css` stays as generated.
- `web/app/styles/screens.css` holds layout and dark-theme values. It points surfaces at the `--rw-*` variables, so both themes work.
- Main buttons use the darker primary: white text on the standard primary is too low in contrast.
- Dialogs are native `<dialog>` elements, which give focus trapping and Escape for free.
- All interface text is Indonesian, as in the legacy app.
- PDF export is the browser's print.
- Rewind keeps its own styles.

## Alternatives Considered

### Import the design system's JavaScript bundle
Adds a second copy of React behaviour and mobile layouts that do not suit dense tables. Rejected.

### Edit the generated CSS for dark mode
The next export would overwrite it. Rejected.

## Consequences

- A new design system export can replace `ds.css`; check `screens.css` after it.
- The browser scripts `web/scripts/g5-e2e.cjs` and `g6*-e2e.cjs` look for the old English labels and no longer pass. `web/scripts/legacy-port-e2e.cjs` covers the main flows in their place.
