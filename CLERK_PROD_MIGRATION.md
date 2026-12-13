# Clerk dev → production migration runbook (Phase 7)

**Status: PREPARED, not executed.** Companion to `SECURITY_REMEDIATION_PLAN.md` Phase 7. The flip is recommended to ride the planned native build (decision D5) — everything below is staged so flip day is short and reversible.

## Current state (measured 2026-12-13 via `securityStatus:report`)

- **18 users, all 18 Clerk-attached, 0 legacy-only, 0 with a legacy passwordHash, 0 legacy auths ever recorded.** Everyone authenticates against the Clerk **development** instance `next-osprey-15.clerk.accounts.dev` (`pk_test_…` baked into OTA bundles and EAS env).
- Because nobody has a legacy password hash, the legacy Convex auth path can authenticate **no one** — relevant to D6 below.
- `ensureUser` attaches Clerk identities to existing rows **by verified email** only when the row has no `clerkId` (Phase 3). Every row today holds a DEV clerkId → **step 5's detach is mandatory** or sign-ins after the flip mint orphan accounts.

## Why passwords are a non-issue here

Clerk does not export password hashes via API (support can, on request) — but with 18 users the clean path is: import users **without** passwords (`skip_password_requirement`), then each person either signs in with Google (no password existed) or taps **Forgot password** once. One small, communicated re-onboarding beats a support-ticket dependency.

---

## Part 1 — Brett's half (Clerk + Google + GoDaddy dashboards, §7 human-only)

1. **Create the production instance.** Clerk Dashboard → the Glucose Guardian application → instance switcher (top bar, says "Development") → **Create production instance** → choose **Clone development settings**.
2. **Domain.** When asked for the production domain, enter `glucoseguardian.io`. Clerk then lists DNS records — typically CNAMEs for `clerk.glucoseguardian.io`, `accounts.glucoseguardian.io`, plus 2–3 `clkmail`/DKIM records for email.
3. **Add each record at GoDaddy:** https://dcc.godaddy.com/manage/glucoseguardian.io/dns → Add → CNAME → paste host/value exactly as Clerk shows. Wait for every record to show **Verified** in Clerk (minutes to ~1h), then Clerk issues SSL.
4. **Google sign-in needs your own OAuth client in production** (dev used Clerk's shared one):
   - console.cloud.google.com → APIs & Services → OAuth consent screen → External → app name "Glucose Guardian", support email, domain `glucoseguardian.io` → publish.
   - Credentials → Create credentials → OAuth client ID → Web application → **Authorized redirect URI**: copy it from Clerk → SSO connections → Google → "Use custom credentials" (it looks like `https://clerk.glucoseguardian.io/v1/oauth_callback`).
   - Paste the Client ID + Client Secret back into that Clerk Google connection and save.
5. **JWT template.** In the **production** instance: JWT templates → confirm a template named exactly `convex` exists (cloning usually carries it). If not: New template → Convex preset → name `convex`.
6. **Collect two values** (don't paste them in chat): the **`pk_live_…` publishable key** (API keys page) and the **Frontend API / issuer URL** (`https://clerk.glucoseguardian.io`).
7. Tell the session "Clerk prod is ready" with the issuer URL; the publishable key goes straight into `artifacts/mobile/.env` (it is public-by-design, like the current `pk_test`).

## Part 2 — flip day, in order (mostly mine; ~1 hour + propagation)

> Run on a quiet evening. Until step 7 completes, existing devices keep working against dev — nothing is cut off at any point.

1. **Sync check** (§1) and a fresh `securityStatus:report` + `credentialBackfill:status` snapshot.
2. **Dual-issuer window ON:**
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN_PROD https://clerk.glucoseguardian.io
   ```
   In `convex/auth.config.ts`, add the second provider line (the snippet is in the file's comment), then `npx convex deploy`. Both instances now validate. *(Convex refuses env vars referenced-but-unset, which is why this line can't ship dormant.)*
3. **Import the 18 users into production Clerk** (script below; needs the dev `sk_test` and prod `sk_live` secret keys as env vars for one terminal session — never committed):
   ```bash
   # list dev users (emails + names), create each in prod without a password
   curl -s "https://api.clerk.com/v1/users?limit=100" -H "Authorization: Bearer $CLERK_DEV_SK" \
     | jq -c '.[] | {email: .email_addresses[0].email_address, first_name, last_name}' \
     | while read -r u; do
         curl -s -X POST "https://api.clerk.com/v1/users" \
           -H "Authorization: Bearer $CLERK_PROD_SK" -H "Content-Type: application/json" \
           -d "$(echo "$u" | jq '{email_address: [.email], first_name, last_name, skip_password_requirement: true}')" \
           | jq -r '.id // .errors[0].message';
       done
   ```
   Mark each imported email **verified** if Clerk didn't (user → email → verify) — the `ensureUser` gate requires it.
4. **Clerk SDK upgrade (H5a):** in `artifacts/mobile`, bump `@clerk/clerk-expo` to latest 2.x (covers GHSA-w24r-5266-9c3c), typecheck + suite; it is JS-only today — if the changelog shows new native modules, STOP and fold the flip into the native build instead.
5. **Detach dev clerkIds** (prepared mutation, already deployed):
   ```bash
   npx convex run clerkMigration:detachDevClerkIds '{"confirm":"DETACH-DEV-CLERK-IDS"}'
   ```
   Expect `{detached: 18, total: 18}`. From this moment until each user signs in again, their row is unattached — which is why steps 5→7 run back-to-back.
6. **Mobile flip:** `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` → `pk_live_…` in **both** spots: `artifacts/mobile/.env` AND `eas env:update --variable-environment production …` (native builds). Full checks (§3), commit, push.
7. **OTA publish** with a release note along the lines of: *"Quick security upgrade: please sign in again. Use Sign in with Google, or tap Forgot password to set a new one — your family's data is untouched."* (This note IS user-visible → releaseNotes.ts entry + Help Mode check per AGENTS §4.)
8. **Verify:** sign in with a test account → profile/logs/codes all present (ensureUser re-attached by email) → CGM chart live → doctor portal sync works. Check `securityStatus:report` shows clerkAttached climbing as devices sign in.
9. **Rollback** (any time before most users re-signed-in): revert `.env` to `pk_test`, republish OTA, re-run nothing — dev instance was never touched; rows re-attach to dev subjects the same way.

## Afterwards

- **D5b (weeks later, when dev-issuer traffic is zero):** move the prod URL into `CLERK_JWT_ISSUER_DOMAIN`, remove the `_PROD` var + second provider line, deploy; rotate/retire the dev keys.
- **D6 note (measured, decide any time):** with 0 legacy hashes and 0 recorded legacy auths, `auth:login`, `auth:getUser`'s legacy arm, and the `legacyAuthArgs` acceptance path authenticate nobody. They can be retired outright in a small Convex-only pass whenever you say so — independent of this migration.

## Open items for flip day

- `utils/helpScripts.ts` + `releaseNotes.ts` + app-map: only the release note is needed (no UI moves).
- Doctor portal is untouched by this migration (its auth is separate).
- The `pk_test` key keeps working for any straggler bundle until D5b — nobody bricks.
