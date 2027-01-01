# PuckPulse

**Live App:** [getpuckpulse.pages.dev](https://getpuckpulse.pages.dev)

A zero-dependency, edge-rendered **Tim Hortons NHL Hockey Challenge** pick analyzer built on **Cloudflare Pages + Cloudflare Workers**. No sign-up required, no clutter—just today’s Pick #1, #2, and #3 lists ranked by a multi-season calibrated goal-probability model with live NHL goal tracking and injury filtering.

## Why PuckPulse Beats Raw Goals/GP Tables

Most Hockey Challenge helpers sort skaters strictly by season `Goals/GP` and flag injuries. In Tim Hortons Hockey Challenge, **a 1-goal game wins identically to a 3-goal hat trick**, and recent role changes (power-play time, line promotions, opponent fatigue) move tonight’s odds far faster than season averages.

### V5 Logistic Goal Pattern Engine
Fitted strictly on 2024–25 + 2025–26 NHL game logs and validated out-of-sample across **32 teams, 273 game days, 819 tier slates, and 14,741 player-games** (`src/engine/patterns.js`):
1. **Exponentially Weighted Ice Time (EWMA TOI) & Shots/60:** Spots top-line and PP1 shooters before season averages catch up, while separating shot-generators from penalty-kill minutes.
2. **Goal-Game Rate (`P(Score)`) over Raw `Goals/GP`:** Rewards consistent single-game scorers over streaky hat-trick inflation.
3. **Venue-Adjusted Matchups & Rest Cadence:** Adjusts for opponent Road GAA (when home) / Home GAA (when away), team offense (`GF/G`), and back-to-back fatigue for both teams.
4. **Empirical-Bayes Player Signals:** Conservative post-goal momentum and shot-backed drought bounce-back signals with shrinkage to avoid small-sample noise.
5. **Hard Injury & Inactivity Gate:** Live ESPN NHL injuries plus a 10-day game-log inactivity check (`OUT`/`IR` zeroed and dropped from top picks; `DTD` heavily discounted).
6. **Live NHL Goal Tracking:** Polls official NHL scoreboards (excluding shootout goals) and highlights live scorers across today’s Tims lists.

## Edge Architecture

- **Frontend (Cloudflare Pages):** Static assets at `https://getpuckpulse.pages.dev` with self-hosted fonts (`Manrope`, `Asta Sans`, `Imbue`), strict CSP (`font-src 'self'`), and cookie-free Cloudflare Web Analytics.
- **API Proxy (Zero-Hop Service Binding):** `functions/api/[[path]].js` forwards `/api/*` directly to the `puckpulse` Cloudflare Worker inside Cloudflare’s edge with zero extra network hop.
- **Backend & Automation (Cloudflare Worker):**
  - **KV Caching:** Single-key 32-team NHL roster cache (`nhl-rosters:v1`) + daily board & live-goals KV/isolate caching to stay well inside Cloudflare Workers Free-plan subrequest and latency budgets.
  - **Cron Trigger (`*/15 * * * *`):** Incrementally keeps all 32 NHL rosters warm and pre-builds today’s ranked board at the edge.
  - **Admin Screenshot Scanner:** Private `/admin` console uses Cloudflare Workers AI Vision (`@cf/meta/llama-3.2-11b-vision-instruct`) to extract daily Tims pick lists from mobile screenshots with constant-time SHA-256 auth (`crypto.subtle.digest`).
  - **Security:** Strict CSP, HSTS, `X-Frame-Options: DENY`, per-IP rate limiting (`429 Retry-After`), bounded streaming JSON parsing (`413`), and server-side input validation.

## Quick Start

```bash
npm test          # Run pattern engine, board service, and Worker security tests (22 tests)
npm run dev       # Start local server at http://127.0.0.1:8787
npm run backtest  # Run walk-forward causal backtest (add -- --live for live NHL logs)
```

## Deploy

```bash
npm run deploy:worker   # Deploy Worker (Cron, KV, Workers AI, /api/*)
npm run deploy:pages    # Deploy Pages (public assets + functions/api proxy)
npm run deploy          # Deploy both
```

Configure the admin console password once as a Worker secret:
```bash
npx wrangler secret put ADMIN_PASSWORD
```

## License

MIT — see [LICENSE](./LICENSE).

*PuckPulse is an independent NHL analytics tool and is not affiliated with Tim Hortons or the NHL.*
