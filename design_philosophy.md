# Jobot Design Philosophy — Hardware-Grade Job Radar

## 1. Visual Identity & Aesthetic Direction
Jobot is a fast, high-signal, developer-grade job discovery tool—not a noisy recruiting portal.
- **Precision Density**: Clean, scannable rows with monospace tabular timestamps (`tabular-nums`), sharp borders, and high signal-to-noise ratio.
- **Hardware-Grade Surfaces**: Nested surface hierarchy (`surface` → `surface-1` → `surface-2`) with 1px hairline borders, subtle top highlights, and crisp focus rings.

## 2. Semantic Tokens & Dual-Theme Parity (Mandatory)
- **Zero Default Grays**: Never use Tailwind `gray-*`, `zinc-*`, `slate-*`, `neutral-*`, or hardcoded hex values inside TSX components.
- **CSS Custom Properties (`web/app/app.css`)**:
  - Dark mode (`:root`, default) and Light mode (`:root.light`) share identical semantic token names:
    - `--bg-surface`, `--bg-surface-1`, `--bg-surface-2`, `--bg-surface-hover`
    - `--border-subtle`, `--border-strong`
    - `--text-heading`, `--text-body`, `--text-muted`
    - `--accent`, `--accent-soft`, `--accent-fg`
    - `--signal-fresh` (24h jobs), `--signal-remote`, `--signal-warn`, `--signal-danger`

## 3. Keyboard-First Command Ergonomics
Power users triage dozens of jobs daily without reaching for a mouse:
- `/` or `⌘K` / `Ctrl+K`: Focus search input.
- `j` / `k`: Move selection down / up in job list.
- `Enter`: Open selected job in inspector.
- `s`: Toggle bookmark/save on selected job.
- `h`: Hide/dismiss selected job from feed.
- `o`: Open canonical apply URL in new tab.
- `Esc`: Clear focus or close detail drawer/modal.
Show subtle `<kbd>` hints inline next to controls—never buried in a manual.

## 4. Master-Detail Split Workspace & Remote-First Ranking
- **Remote-First Default Order**: By default, `remote` postings always rank above `hybrid`, `unknown`, and `onsite` (ordered newest-first within each tier), with a clear sort toggle (`Remote First` | `Newest`) for power users.
- **Desktop (`>= 1024px`)**: Sticky compact filter header + split two-column body (scrollable job feed on left, sticky Detail Inspector on right) so users never lose scroll position while reading descriptions.
- **Mobile (`< 1024px`)**: Full-width feed with a slide-over Detail Drawer on tap.

## 5. Personal Interest Radars (Local-First)
- Users save named filter combinations ("Radars", e.g., *Remote TS/Rust*, *India Backend*) in `localStorage`.
- Switching Radars applies query, work mode, role, region, tags, and freshness filters instantaneously via URL search params (`?q=...&mode=remote&tags=typescript`).

## 6. Attribution & Ethical Scraping Compliance
- Always preserve and render direct attribution links (`source` badge + `source_url` where required by feeds such as Remote OK / We Work Remotely) alongside the direct `apply_url`.

## 7. Universal Zero Redundancy Rule
Every user intent on any viewport must have **exactly one canonical trigger**:
1. Never render two "Reset filters", "Save Radar", or "Clear hidden" buttons simultaneously in the same view.
2. When an empty state provides a primary CTA (e.g., `Reset filters` or `Show all jobs`), any duplicate trigger in the header/toolbar MUST be suppressed while empty.
3. No decorative hero banners, marketing fluff, or duplicate stat counters above the feed.
4. Statically verified on every test run by `web/app/tests/zeroRedundancy.test.ts`.
