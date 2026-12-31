# PuckPulse — Product Brief

## Purpose
PuckPulse helps Tim Hortons NHL Hockey Challenge players choose the single highest-probability goal scorer from each of the 3 daily pick lists—faster and smarter than raw Goals/GP spreadsheets.

## Core Edge Over Existing Helpers
Most helpers sort players strictly by season `Goals/GP` and flag injuries. In Tim Hortons Hockey Challenge, **a 1-goal game wins identically to a 3-goal hat trick**, and players exhibit measurable short-term scoring patterns. PuckPulse ranks each list using:
1. **Goal-Game Rate (`P(Score)`)** alongside `Goals/GP` (separating consistent 1-goal scorers from streaky multi-goal spikes).
2. **Post-Goal Momentum (`P(Score | Scored Last Game)`)**: Empirical-Bayes-smoothed repeat rate after scoring.
3. **Drought Bounce-Back (`P(Score | Scoreless Streak)`)**: Historical conversion rate when a shooter is due after a scoreless stretch.
4. **Active Streak & Recent Form**: Last-5 / Last-10 goal-game trajectory.
5. **Shot Volume & Ice-Time Surge**: Leading indicators (`L5 Shots/GP` and `L5 TOI` vs season baseline) that catch line promotions before `G/GP` catches up.
6. **Home/Away Venue Split**: Player's historical scoring-game rate in tonight's exact venue.
7. **Opponent GAA & Rest Cadence**: Tonight's opponent goals allowed per game and back-to-back fatigue.
8. **Hard Injury & Availability Gate**: Live NHL injury status (`OUT`/`IR`/`LTIR` excluded from top picks; `DTD`/recent scratch heavily discounted with clear warning).

## Target User & Usage Scene
- **Who:** Everyday Tim Hortons NHL Hockey Challenge players (casual fans to daily streak chasers trying to hit 7-day free coffee streaks).
- **When & Where:** On phones during morning coffee or 10 minutes before 7:00 PM ET puck drop, plus desktop checks before afternoon/evening list refreshes.
- **Account Model:** Zero sign-up required. Daily ticket selections, theme preference, and custom pasted lists stay local in the browser.
- **Monetization:** Clean, CLS-safe display ad slots (top banner, between-list inline slot, mobile sticky footer slot) that never cover interactive controls or degrade Core Web Vitals.

## Surface Mode
**Operate** — fast decision tool where a user can pick 3 players in under 30 seconds and inspect the exact game-by-game pattern math on demand.
