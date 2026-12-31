---
name: PuckPulse — Rink White & Goal Red
mode: operate
colors:
  white-ground: "#ffffff"
  paper-soft: "#f9f8f7"
  surface-tint: "#f4f2f0"
  goal-red: "#c8102e"
  goal-red-hover: "#a50c25"
  goal-red-soft: "#fdf2f4"
  goal-red-border: "#f2c6ce"
  ink-primary: "#171717"
  ink-secondary: "#525252"
  ink-muted: "#737373"
  hairline: "#e7e4e1"
  hairline-strong: "#d4cfca"
  caution-ink: "#92400e"
  caution-bg: "#fef7e8"
  caution-border: "#f3d8a0"
typography:
  display:
    fontFamily: "Imbue, Georgia, serif"
    weight: 700
  body:
    fontFamily: "Manrope, system-ui, sans-serif"
    size: "15px"
  label:
    fontFamily: "Asta Sans, Manrope, sans-serif"
    size: "12px"
---

# Design System: PuckPulse — Rink White & Goal Red

## Creative Direction
**White & Red ONLY** — single crisp daylight mode, zero dark mode toggle, zero dense stat spreadsheets.

### Key Principles
1. **3-List Clarity First:** Desktop shows **Pick #1, Pick #2, and Pick #3 side-by-side** so you choose all 3 players at a glance without fighting 13-column tables. Mobile switches smoothly between Pick 1, 2, and 3 with a docked red `Copy 3 Picks` bar.
2. **Minimal Stats by Default:** Every player row shows only Rank, Name, Matchup, Win Chance %, a 10-game red/light Goal Pulse strip, and one plain-English reason (`Hot after goal`, `Due to score`, `High shot pace`, `Out — Avoid`). Full math stays tucked behind an optional `"Why?"` toggle.
3. **Strict White & Red Palette:** Pure white (`#ffffff`) and warm ice-white (`#f9f8f7`) surfaces, deep charcoal ink (`#171717`), and Goal Red (`#c8102e`) strictly for primary actions, active picks, goal-scoring dots, and brand identity.
4. **Ad-Ready Zero-CLS Slots:** Reserved banner containers that never shift layout or cover controls.
