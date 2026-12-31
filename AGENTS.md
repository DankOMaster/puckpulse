---
description: PuckPulse engineering, design, security, SEO, and pattern-modeling standards.
---

# PuckPulse Workspace Rules

Always follow the distilled rules in `docs/AI_INSTRUCTIONS_PLAYBOOK.md`, `PRODUCT.md`, and `DESIGN.md` on every task in this repository.

## Core Standards
1. **Honest causal stats only:** Every pattern metric must come from real NHL game logs or clearly labeled synthetic test fixtures—never fabricate numbers, testimonials, or fake odds.
2. **Impeccable Operate discipline:** Scanability first, mobile-first ergonomics (44x44px touch targets), zero AI slop (no purple gradients, no nested cards, no eyebrow kickers, no emoji icons, no left accent stripes).
3. **Self-hosted assets & GDPR compliance:** Keep all fonts self-hosted under `public/assets/fonts/` with `font-src 'self'` in CSP.
4. **Cloudflare Workers best practices:** Keep `compatibility_date` current, keep `observability.enabled` and `observability.traces.enabled` true, validate all inputs server-side, and cache external API responses cleanly.
5. **Goal-driven verification:** Run `npm test` after every code change.
