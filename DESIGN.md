---
name: PuckPulse — Rink Ledger (Ice Paper · Arena Navy · Goal Lamp Crimson)
mode: operate
colors:
  ice-paper: "#f5f6f2"
  rink-sheet: "#ffffff"
  rink-subtle: "#ecefe8"
  arena-navy: "#0f1c2e"
  arena-navy-soft: "#1c2d45"
  ink-primary: "#111b28"
  ink-secondary: "#3d4d61"
  ink-muted: "#58677a"
  hairline: "#d7dde3"
  goal-crimson: "#c81e2b"
  goal-crimson-hover: "#a81722"
  goal-crimson-tint: "#fdf1f2"
  signal-lift: "#0f6e4b"
  signal-lift-bg: "#e9f6f0"
  signal-warn: "#9a5204"
  signal-warn-bg: "#fef5e7"
  signal-danger: "#b42318"
  signal-danger-bg: "#feecec"
typography:
  display:
    fontFamily: "Imbue, Georgia, serif"
    weight: 600
    tracking: "-0.02em"
  body:
    fontFamily: "Manrope, system-ui, sans-serif"
    size: "15px"
    lineHeight: 1.5
  label:
    fontFamily: "Asta Sans, Manrope, sans-serif"
    size: "12px"
    tracking: "0.05em"
---

# Design System: PuckPulse — Rink Ledger

## Creative Direction (Operate Mode)
Designed for the real physical use scene: checking picks on a phone in daylight or coffee-line lighting, with an optional **Arena Night** dark theme for evening puck-drop checks.

### Four World Contributions
1. **Palette (60 / 30 / 10):**
   - **60% Ice Paper (`#f5f6f2`) & Crisp Rink Sheet (`#ffffff`):** Clean daylight readability for dense hockey stats without eye strain.
   - **30% Arena Navy (`#0f1c2e`):** Committed top navigation shell, primary scoreboard strip, and dark-ink data authority.
   - **10% Goal Lamp Crimson (`#c81e2b`):** Reserved strictly for the goal-light pulse cells, primary ticket lock action, and active list selection—never flooding whole sections.
   - **Dedicated Semantic Tones:** Emerald Lift (`#0f6e4b` on `#e9f6f0`) for verified positive pattern edges, Amber Caution (`#9a5204` on `#fef5e7`) for Day-to-Day / scratch risk, and Signal Red (`#b42318` on `#feecec`) for Out / IR exclusions.
2. **Typography (Self-Hosted):**
   - `Imbue` for condensed arena-scoreboard numerals (Win %, streak counts, brand header).
   - `Manrope` for player names, pattern explanations, and body copy (`tabular-nums` on every number).
   - `Asta Sans` for compact uppercase column headers, list tabs, and team abbreviations.
3. **Density:**
   - Tight analytical rows on desktop with instant expandable Pattern Dossier drawers.
   - Focused mobile cards with sticky `Pick 1 / Pick 2 / Pick 3` switcher and a docked 3-pick Ticket Bar—eliminating horizontal 13-column spreadsheet scrolling on phones.
4. **Signature Move — The 10-Game Goal Pulse Strip:**
   - Every player row displays an inline 10-cell game-log pulse strip (oldest → newest) where goal-scoring games light up in Goal Lamp Crimson (`#c81e2b`) and multi-goal games carry a bright inner pip, paired directly with the player's highest-impact active pattern pill (`Repeat +18%`, `Bounce-Back`, `Shot Surge`). Users read a player's scoring rhythm in under one second.

## Hard Bans Enforced
- No eyebrow kickers above headings.
- No nested cards inside cards.
- No one-sided colored accent bars on cards.
- No purple/neon gradients, decorative glassmorphism, or emoji icons (crisp custom inline SVGs only).
- No layout shift from ads: every ad slot reserves exact height (`min-height`) with clear `Advertisement` labeling.
