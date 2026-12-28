# NIVARA security audit and remediation status

Date: 2026-12-28

Scope: Next.js application (`app/`, `components/`, `lib/`), API routes, Supabase schema and
migrations, SQL functions, environment files, Git tracking and history, dependencies, and
GitHub configuration in this repository.

No secret values are included in this document or in logs.

## Secret and environment trace

| Variable | Public or private | Used in | Reaches frontend? |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Public | `lib.supabase-browser.ts` | Yes, by design |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public (publishable) | `lib.supabase-browser.ts` | Yes, by design; RLS protects data |
| `SUPABASE_URL` | Server config | `lib.nixi-api.ts`, `lib.staff-api.ts`, `lib/notifications/flush.ts`, `/api/register`, `/api/appointment-requests` | No |
| `SUPABASE_SERVICE_ROLE_KEY` | Private | same server modules | No |
| `SUPABASE_ANON_KEY` | Server-side use of public key | `lib.staff-api.ts` (staff routes run as the signed-in user) | No |
| `NIXI_API_KEY` | Private | `lib.nixi-api.ts` (bearer check), `mcp/server.mjs` (server-to-server) | No |
| `OTP_HMAC_SECRET` | Private | `lib.nixi-api.ts` (OTP HMAC), `/api/register` (rate-limit hash) | No |
| `RATE_LIMIT_SECRET` (new, optional) | Private | `lib/rate-limit.ts` | No |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | Private | `/api/nixi/tts` | No |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `EMAIL_FROM` | Private | `lib/notifications/email.ts`, `flush.ts` | No |
| `CRON_SECRET` | Private | `/api/notifications/retry` | No |

Findings:

- `.env` exists locally and is ignored by `.gitignore`; it is not tracked.
- No `.env`, `.env.local`, private key or certificate is tracked in Git. Only `.env.example`
  is tracked, with placeholders.
- A scan of all Git history (`git log --all -p`) for JWT-style tokens, provider keys, GitHub,
  AWS, Google, Slack, Stripe and OpenAI key patterns found no matches. No history rewrite is
  needed based on this scan.
- No secret is referenced in a client component or placed in a URL.
- `NIXI_API_KEY` is verified server-side in `lib.nixi-api.ts` with a length check and
  `timingSafeEqual`.

## Vulnerabilities and remediation

Severity: Critical / High / Medium / Low.

| # | Severity | Affected file | Finding | Impact | Remediation | Status |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | High | `app/api/nixi/tts/route.ts` | Unauthenticated, billable ElevenLabs endpoint had no rate limit, no Content-Type check and no body size limit. | A script could drain the ElevenLabs quota and raise cost. | Added JSON guard (`415`/`413`), per-IP distributed rate limit (20/min), no-store headers; fails closed in production when the limiter is unavailable. | Fixed in code; apply migration and set `RATE_LIMIT_SECRET` |
| 2 | High | All API routes | No security headers (CSP, HSTS, frame protection, referrer and permissions policy); framework banner exposed. | Clickjacking, MIME sniffing, missing transport policy, weaker XSS containment. | Added `next.config.ts` with CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `Referrer-Policy`, `Permissions-Policy`, COOP, `poweredByHeader: false`, and no-store for `/api/*`. CSP keeps Three.js, R3F, GLB loading, Supabase and browser speech working. | Fixed in code; check pages in a browser after deploy |
| 3 | Medium | All API routes | No Content-Type, body size or Origin checks on JSON endpoints; `req.json()` read unbounded bodies. | Oversized payloads, cross-origin state-changing browser requests, parser abuse. | Added `lib/http-server.ts` `guardJson` (origin check, `application/json` required, 16-64 KB caps) and wired it into every POST route. `components/Register.tsx` now sends `Content-Type: application/json`. | Fixed |
| 4 | Medium | `/api/nixi/*`, `/api/appointment-requests/*` | Only `/api/register` had rate limiting. Booking, OTP and staff endpoints had no API-layer limits. | OTP flooding, appointment flooding, cost abuse, brute-force pressure. | Added `consume_rate_limit` SQL function and `lib/rate-limit.ts` using a private Supabase table (works across serverless instances, HMAC-hashed keys). Wired into Nixi, staff and TTS routes with per-IP or per-token limits. | Fixed in code; apply migration `20261229000000_api_rate_limits.sql` |
| 5 | Medium | `app/api/register/route.ts` | Reused `OTP_HMAC_SECRET` as the rate-limit hash key. | One key served two cryptographic purposes. | Added optional `RATE_LIMIT_SECRET`, preferred when set, with fallback to the existing secret so deployment does not break. | Fixed |
| 6 | Medium | CI / repository | No GitHub Actions workflow, Dependabot, secret scanning or static analysis. | Security regressions could be merged unnoticed. | Added `.github/workflows/security.yml` (typecheck, boundary check, tests, build, client bundle secret scan, `npm audit`, gitleaks, CodeQL with `security-extended`) and `.github/dependabot.yml`. | Fixed in repo; enable secret scanning/push protection in GitHub settings |
| 7 | Low | Server-only modules | Server-only files were protected by comments only. No automated boundary check or startup validation. | A future import of a server module into a client component could leak secrets. | Added `lib/env.server.ts` (startup validation, names only), `instrumentation.ts`, and `scripts/check-server-imports.mjs` (fails CI if a client file imports server modules or reads secret env vars). | Fixed |
| 8 | Low | `app/api/nixi/tts/route.ts` | Error responses for some cases lacked `Cache-Control: no-store`; upstream provider error code returned to caller. | Minor caching of error responses; provider detail disclosure. | Added no-store to all responses. Kept provider status/code for the fallback diagnostic (non-secret, useful for debugging). | Fixed (provider detail kept; review if not wanted) |
| 9 | Low | `supabase/migrations` | Verification of RLS and function grants relied on manual review. | Drift could go unnoticed. | Reviewed all migrations: RLS is enabled on every public table, browser roles are revoked from sensitive tables, SECURITY DEFINER functions set `search_path` and are restricted to the correct roles. Added read-only check queries in `supabase/inspect/security_checks.sql`. | Reviewed; run query 1-4 against production |

## Database security review

Reviewed migrations `20261226000000` through `20261228010000` and the new
`20261229000000_api_rate_limits.sql`.

- RLS is enabled on: `registrations`, `profiles`, `clinics`, `memberships`, `doctors`,
  `services`, `doctor_availability`, `doctor_lunch_breaks`, `patients`, `appointments`,
  `pending_changes`, `call_logs`, `decision_audit`, `security_audit`, `staff_invites`,
  `identity_challenges`, `notification_outbox`.
- Browser roles (`anon`, `authenticated`) have no privileges on `registrations`,
  `staff_invites`, `identity_challenges`, `notification_outbox`, `security_audit`,
  `api_rate_limits`, `registration_rate_limits`.
- Tenant isolation is enforced with RLS helper functions (`private.has_clinic_role`,
  `private.is_assigned_doctor`, `private.doctor_can_access_*`) that use `auth.uid()` and
  `security definer` with `set search_path = ''`.
- Staff cannot change their own role or clinic: direct writes to `memberships` are revoked.
  Staff management goes through `add_clinic_member`, `remove_clinic_member`,
  `create_staff_invite`, `accept_staff_invite`, `review_join_request`, which check roles.
- `clinicId` in an API request is checked against the caller's membership
  (`app/api/appointment-requests/route.ts`, `lib.staff-api.ts`), and RLS enforces the same
  rule for direct Supabase queries.
- SECURITY DEFINER review:
  - `private.*` helpers: `search_path = ''`, fully qualified objects, revoked from
    `public`/`anon`.
  - `public.create_clinic`, `add_clinic_member`, `remove_clinic_member`,
    `review_pending_change`, `get_available_slots`, `create_staff_invite`,
    `accept_staff_invite`, `list_clinic_staff`, `my_join_requests`, `list_join_requests`,
    `review_join_request`, `save_doctor_slots`, `get_day_slots`: authenticated only, check
    caller identity/role inside the function.
  - `public.create_new_request`, `create_new_request_with_email`,
    `create_verified_change_request`, `create_staff_change_request`,
    `start_identity_check`, `confirm_identity_check`, `expire_pending_changes`,
    `claim_notifications`, `consume_registration_rate_limit`, `consume_rate_limit`:
    `service_role` only (server-side).
  - No function accepts a client-supplied role or tenant bypass. `consume_rate_limit`
    validates every argument and is private-table backed.
- OTP design: random 6-digit code, HMAC-SHA256 with server secret and challenge ID, only the
  hash is stored, 5-minute expiry, 5 attempts, single-use consumption, 3 starts per
  appointment per hour, generic responses, no code in responses or logs. `confirm_identity_check`
  never raises on a wrong code so the attempt count is always stored. No change weakened this.
- SQL injection: all queries use Supabase filters or parameterized RPC arguments. No SQL
  string concatenation with user input. Inputs are validated (UUID, ISO date/time, phone,
  email, action).
- XSS: no `dangerouslySetInnerHTML`; React escapes all user text (names, messages, emails).

## API endpoint inventory (after changes)

| Endpoint | Method | Auth | Authorization | Validation | Rate limit |
| --- | --- | --- | --- | --- | --- |
| `/api/nixi/directory` | POST | `NIXI_API_KEY` (constant-time) | Server key | JSON, body limit, UUID | 600/min per key |
| `/api/nixi/slots` | POST | `NIXI_API_KEY` | Server key | JSON, UUID, date | 600/min per key |
| `/api/nixi/requests` | POST | `NIXI_API_KEY` | Server key; creates pending only | JSON, UUID, phone, email, ISO time | 120/min per key + DB per-phone limit |
| `/api/nixi/requests/verified` | POST | `NIXI_API_KEY` | Verified challenge; single use | JSON, UUID, ISO time | 120/min per key |
| `/api/nixi/identity/start` | POST | `NIXI_API_KEY` | Server key | JSON, UUID, phone, date, action | 60/min per key + DB 3/hour per appointment |
| `/api/nixi/identity/confirm` | POST | `NIXI_API_KEY` | Server key | JSON, UUID, 6 digits | 120/min per key + DB 5 attempts |
| `/api/nixi/tts` | POST | Public | Public | JSON, text length, 16 KB body | 20/min per IP, fail closed in production |
| `/api/appointment-requests` | GET | Supabase user token | RLS | UUID query param | 120/min per token |
| `/api/appointment-requests` | POST | Supabase user token | Membership role (owner/admin/receptionist) | JSON, UUID, ISO time | 120/min per token |
| `/api/appointment-requests/review` | POST | Supabase user token | RLS + DB role check | JSON, UUID, decision | 120/min per token |
| `/api/appointment-requests/identity/start` | POST | Supabase user token | Membership role | JSON, UUID, phone, date | 60/min per token |
| `/api/appointment-requests/identity/confirm` | POST | Supabase user token | Membership role | JSON, UUID, code | 120/min per token |
| `/api/register` | POST | Public | Public form | JSON, field rules, mobile/email/PIN | 5/hour per IP (DB) |
| `/api/notifications/retry` | GET | `CRON_SECRET` (timing-safe) | Server only | Secret presence and length | Not exposed to browsers; protected by secret |

Other HTTP methods are not exported by route handlers, so Next.js returns `405`.

## Files modified and created

Created:

- `next.config.ts`
- `instrumentation.ts`
- `lib/env.server.ts`
- `lib/http-server.ts`
- `lib/rate-limit.ts`
- `supabase/migrations/20261229000000_api_rate_limits.sql`
- `supabase/inspect/security_checks.sql`
- `supabase/tests/security.test.mjs`
- `scripts/check-server-imports.mjs`
- `scripts/scan-client-secrets.mjs`
- `.github/workflows/security.yml`
- `.github/dependabot.yml`
- `SECURITY.md`
- `SECURITY_AUDIT.md`

Modified:

- `app/api/nixi/tts/route.ts`
- `app/api/nixi/directory/route.ts`
- `app/api/nixi/slots/route.ts`
- `app/api/nixi/requests/route.ts`
- `app/api/nixi/requests/verified/route.ts`
- `app/api/nixi/identity/start/route.ts`
- `app/api/nixi/identity/confirm/route.ts`
- `app/api/appointment-requests/route.ts`
- `app/api/appointment-requests/review/route.ts`
- `app/api/appointment-requests/identity/start/route.ts`
- `app/api/appointment-requests/identity/confirm/route.ts`
- `app/api/register/route.ts`
- `components/Register.tsx` (sends JSON Content-Type header only)
- `package.json` (scripts only; no new dependencies)
- `.env.example`, `.gitignore`

Note: `lib/nixi-speech.ts` had a small uncommitted readability change from earlier work; it
only logs the provider status on fallback.

## Environment variables requiring configuration

Set on the server (production): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`,
`SUPABASE_ANON_KEY`, `NIXI_API_KEY`, `OTP_HMAC_SECRET`, `RATE_LIMIT_SECRET` (or keep using
`OTP_HMAC_SECRET`), `CRON_SECRET`, and the optionals for enabled features:
`ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `EMAIL_FROM`.
Browser: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. Optional:
`NEXT_PUBLIC_SITE_URL`, `TRUST_PROXY`.

No new required variables were added; `RATE_LIMIT_SECRET` is optional with fallback.

## Remaining risks and follow-ups

1. The CSP allows `'unsafe-inline'` for scripts because Next.js hydration uses inline scripts.
   A nonce-based CSP through `proxy.ts` would be stronger but makes pages dynamic and risks
   breaking the 3D pages. Evaluate separately.
2. The rate limiter fails open on store errors for non-TTS routes (logged). TTS fails closed in
   production. Monitor logs for "Rate limit store error".
3. Applying `20261229000000_api_rate_limits.sql` is required. If it is not applied, TTS falls
   back to browser speech in production and other routes run without API rate limits until
   the migration is applied.
4. OTP delivery provider is not implemented (`otpSender` returns null). Both identity start
   routes return 503 by design. No SMS/WhatsApp cost or spoofing risk until a provider is added;
   add provider-side rate limits when connecting one.
5. Supabase Auth settings (email confirmation, password policy, rate limits) live in the
   Supabase dashboard and could not be checked from the repository. Enable email confirmation
   in production and review `supabase/config.toml` auth limits.
6. GitHub repository settings (secret scanning, push protection, Dependabot alerts, branch
   protection) must be enabled in GitHub. Required reviewers for the security workflow are a
   repository setting.
7. No ESLint configuration exists in the project; CI runs typecheck, build and tests instead of
   ESLint. Adding ESLint is a follow-up if wanted.
8. `mcp/` has its own dependency tree and test script; `npm audit` at the root does not cover
   it. Run `npm audit` in `mcp/` separately.
9. Real-data security testing against a local Supabase stack was not run in this environment
   (Docker was not available). See "Security test results".

## Security test results

Executed locally on 2026-12-28:

- `node scripts/check-server-imports.mjs` - passed.
- `npm test` (`nixi_routes.test.mjs`, `notifications.test.mjs`, `security.test.mjs`) - passed, 23 of 23 tests. Covers auth key checks, timing-safe key compare, OTP hash handling, single-use/generic replies, input validation, JSON guard, cross-origin rejection, oversize rejection, IP header trust, env validation, rate-limit fail-safe and the server/client boundary check.
- `npm run typecheck` (`tsc --noEmit`) - passed with 0 errors.
- `npm run build` - passed (all pages and API routes built).
- `node scripts/scan-client-secrets.mjs` - passed (25 bundle files scanned after the build).
- `npm audit --omit=dev --audit-level=high` - 0 vulnerabilities.
- Started the production build locally on 127.0.0.1:3011: confirmed the CSP and other security headers on `/`, `415` for `text/plain` POST to `/api/register`, `Cache-Control: private, no-store, max-age=0, must-revalidate` on API responses, and the startup env check logging variable names only.

Not executed here (requires local Supabase with Docker or deployed staging):

- Full API test suite `supabase/tests/api.mjs` through `supabase/tests/verify_local.mjs`
  (anonymous access, cross-clinic access, role escalation, expired/invalid token, OTP limits,
  appointment modification, public privileged API access, cross-origin state changes,
  cross-request rate limits). These tests already exist in the repository and cover these
  scenarios; run them after applying migrations.
- SQL checks in `supabase/inspect/security_checks.sql` against production or staging.
- Browser verification of the CSP with the 3D mascot, TTS fallback and staff pages.

## Manual deployment actions required

1. Apply `supabase/migrations/20261229000000_api_rate_limits.sql` to each Supabase environment
   (development, preview, production) before deploying this code.
2. Set `RATE_LIMIT_SECRET` (32+ random characters) in production and preview. Optional but
   recommended to separate it from `OTP_HMAC_SECRET`.
3. Run `supabase/inspect/security_checks.sql` queries 1-4 on production and confirm: no table
   without RLS, no unexpected grants to `anon`, no unexpected execute grants on SECURITY
   DEFINER functions, all functions have a fixed `search_path`.
4. Enable GitHub secret scanning, push protection, Dependabot alerts, CodeQL and branch
   protection on `main`.
5. Confirm production secrets are only in the Vercel Production environment and preview
   deployments use separate/test credentials.
6. Enable email confirmation and a stronger password policy in Supabase Auth for production.
7. After deploy, verify security headers with `curl -I https://<prod-domain>/` and confirm
   CSP is present, then load the home page, `/nixi` (3D model and speech), `/join` (form
   submit), `/login`, and `/virtual` (staff review) in a browser.
8. Confirm `POST /api/nixi/tts` returns `429` after 20 rapid requests and that TTS still works
   below the limit.
9. Run `supabase/tests/verify_local.mjs` against the local Supabase stack to execute the full
   API security test suite.
10. Configure backups and point-in-time recovery on the production Supabase project.

## What is not claimed

This audit does not prove that NIVARA is completely secure or production-ready. It found and
fixed concrete issues in the repository, and documented what remains for infrastructure,
provider settings and manual verification. Re-run the checks after every change.
