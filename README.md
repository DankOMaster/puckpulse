# PuckPulse

Pattern-driven **Tim Hortons NHL Hockey Challenge** pick analyzer built on **Cloudflare Workers** with zero external npm runtime dependencies and zero sign-up required.

## Why PuckPulse Outperforms Raw Goals/GP Tables
Most helpers sort players strictly by season `Goals/GP` and flag injuries. In Tim Hortons Hockey Challenge, **a 1-goal game wins the exact same as a 3-goal hat trick**, and individual skaters exhibit repeatable short-term scoring patterns.

PuckPulse computes a causal 1+ goal probability for every player across **Pick List #1, #2, and #3** using:
1. **Goal-Game Rate (`P(Score)`)** alongside `Goals/GP` (flags hat-trick inflation).
2. **Post-Goal Momentum (`P(Score | Scored Last Game)`)** with Empirical Bayes shrinkage.
3. **Active Streak & Drought Bounce-Back (`P(Score | Scoreless >= 2G)`)**.
4. **Shot Volume & Ice-Time Surges** (`L5 Shots/GP` and `L5 TOI` vs season baseline).
5. **Home/Away Venue Splits**, **Opponent GAA**, and **Back-to-Back Rest**.
6. **Hard Injury & Scratch Gate**: live ESPN NHL injuries + 10-day game-log inactivity guard (`OUT`/`IR` zeroed and excluded from top picks; `DTD` heavily discounted).

## Quick Start (Local)
```bash
npm test          # Run pattern engine, board service, and Worker security tests
npm run dev       # Start local server at http://127.0.0.1:8787
npm run backtest  # Run walk-forward causal backtest (add -- --live for live NHL logs)
```

## Deploy to Cloudflare (Pages + Workers)
Public site: `https://getpuckpulse.pages.dev` (Cloudflare Pages proxying `/api/*` via zero-hop Service Binding `PUCKPULSE_WORKER` to the `puckpulse` Worker).

```bash
npm run deploy:worker   # Deploy Worker (Cron, KV, Workers AI, /api/*)
npm run deploy:pages    # Deploy Pages (public assets + functions/api proxy)
npm run deploy          # Deploy both
```
`wrangler.jsonc` configures:
- **Workers Static Assets** (`./public`) with Worker-first API routing (`/api/board`, `/api/live-goals`, `/api/custom-board`, `/api/player/:id`, `/api/health`)
- **Cron Trigger** (`*/15 * * * *`) to keep all 32 NHL rosters and the daily board warm in Cloudflare KV
- **Workers Logs & Traces** observability enabled

## Monetization & Compliance
- Reserved, zero-CLS ad slots (`top-banner` and `mid-inline`) ready for AdSense / Mediavine / Playwire scripts
- Self-hosted fonts (`Manrope`, `Asta Sans`, `Imbue`) with strict CSP (`font-src 'self'`)
- Built-in Privacy, Cookie, and non-affiliation disclosures

*PuckPulse is an independent NHL analytics tool and is not affiliated with Tim Hortons or the NHL.*
