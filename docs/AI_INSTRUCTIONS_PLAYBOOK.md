# PuckPulse — AI Instructions Playbook

Distilled engineering, UI/UX, copywriting, security, legal, scaling, and SEO standards adapted from the user's 50-item AI instructions playbook.

## Engineering Discipline
- Be direct and honest; verify every claim with real data or tests.
- Simplicity first: write the minimum clean code with zero speculative bloat.
- Goal-driven verification: write tests and live checks for every core module.

## Anti-Vibe-Coded UI Standards
- Ban generic AI tropes: purple-blue gradients, glowing radial orbs, dot grids, decorative glassmorphism, sparkle icons, emoji icons, eyebrow kickers above headings, nested cards inside cards, and one-sided accent bars.
- Hick's Law: one obvious primary action per screen; demote secondary controls cleanly.
- Skeleton loaders on async fetches; intentional empty states explaining why, what awaits, and one clear action.
- Dedicated semantic color ramps (`lift/success`, `caution/warning`, `danger/out`) separated from brand palette.
- Self-host all web fonts (`font-src 'self'`) for privacy/GDPR compliance and zero CLS.

## Security, Legal, Scaling & SEO
- Zero secrets in client bundles or Git; server-side input validation; strict security headers (`CSP`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`, `HSTS`).
- Per-IP rate limiting (`429`) and bounded request bodies.
- Compute once, cache once, serve fast (Cloudflare Cache API / KV + scheduled refresh).
- Honest non-affiliation disclosure, Privacy/Cookie disclosure for ad networks, WCAG AA contrast and full keyboard accessibility.
- Technical SEO: unique `<title>`, meta description, single `<h1>`, JSON-LD schema, `robots.txt`, `sitemap.xml`, OG tags, custom SVG favicon, CLS-safe reserved ad slots.
