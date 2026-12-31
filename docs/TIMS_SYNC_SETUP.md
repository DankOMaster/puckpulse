# Automated Tim Hortons List Sync Setup (Option 2)

PuckPulse runs a **15-minute Cloudflare Cron trigger** (`*/15 * * * *`) that automatically pulls today's 3 Tim Hortons NHL Hockey Challenge player lists, caches them in **Cloudflare KV (`PUCKPULSE_KV`)**, and re-ranks them with live NHL game logs and ESPN injuries for every visitor.

> **Security rule:** Always use a **separate throwaway Tims Rewards account** (no credit cards, no personal info, zero points) and store tokens strictly via `wrangler secret put`—never commit secrets to Git.

## 1. Capture the Hockey Challenge Request Locally
1. Create a separate throwaway Tims Rewards account.
2. Open the Tim Hortons Hockey Challenge in a desktop browser (DevTools → **Network** → filter **Fetch/XHR**) or on your phone using a local proxy (Proxyman / Charles / mitmproxy).
3. Find the JSON response containing today's 3 player groups (Pick #1, #2, #3) and note:
   - Request URL (`https://...`)
   - HTTP method (`GET` or `POST`, plus request body if GraphQL)
   - Auth header (`Authorization: Bearer ...`) or `Cookie` header

## 2. Test Locally First (Optional)
Copy `.env.example` to `.env` (gitignored), fill in `TIMS_FEED_URL` and `TIMS_AUTH_HEADER`, and verify the parser extracts all 3 lists cleanly:
```powershell
node --env-file=.env scripts/test-tims-sync.mjs
```

## 3. Save Secrets to Cloudflare Workers
Set the secrets directly in Cloudflare (encrypted at rest, never stored in source code):
```powershell
cd "/path/to/puckpulse"
npx wrangler secret put TIMS_FEED_URL
npx wrangler secret put TIMS_AUTH_HEADER
```
Optional secrets (only if your captured request requires them):
```powershell
npx wrangler secret put TIMS_COOKIE
npx wrangler secret put TIMS_REQUEST_METHOD
npx wrangler secret put TIMS_REQUEST_BODY
npx wrangler secret put TIMS_EXTRA_HEADERS_JSON
```

## 4. Monitor Sync Health
Check `https://puckpulse.example.workers.dev/api/health` anytime:
- `timsSyncConfigured: true` confirms the URL secret is active.
- `syncStatus` reports the latest Cron sync time, player counts `[list1, list2, list3]`, or a safe error message (e.g., `HTTP 401 — rotate throwaway session token`) if the token expires.
- If a token expires mid-day, PuckPulse continues serving today's last successfully synced lists from KV while refreshing live ESPN injuries every 15 minutes until you rotate the secret.
