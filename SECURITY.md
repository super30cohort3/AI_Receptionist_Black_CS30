# NIVARA security guide

This file explains how secrets, environments, authentication and deployment are handled.
See `SECURITY_AUDIT.md` for audit findings and their status.

## Secret management

- All private keys stay on the server. Only `NEXT_PUBLIC_SUPABASE_URL` and
  `NEXT_PUBLIC_SUPABASE_ANON_KEY` are safe in a browser. They are public by design, and RLS
  decides what each signed-in person can read.
- Never use the `NEXT_PUBLIC_` prefix for the service-role key, `NIXI_API_KEY`,
  `OTP_HMAC_SECRET`, `RATE_LIMIT_SECRET`, `GROQ_API_KEY`, `ELEVENLABS_API_KEY`, Gmail credentials or
  `CRON_SECRET`.
- Never hardcode credentials in source, SQL, configuration or docs.
- Never log secret values, OTP codes, tokens, full phone numbers or request bodies.
- `lib/env.server.ts` checks required variables on server start and logs variable names only.
  Routes also fail safely with `503` when their required variables are missing.
- `scripts/check-server-imports.mjs` and `scripts/scan-client-secrets.mjs` run in CI and fail
  when server-only modules or secrets reach a client component or the client bundle.
- `.gitignore` excludes local env files, private keys, certificates and logs. `.env.example`
  contains placeholders only.

## Environment configuration

Copy `.env.example` to `.env.local` for local work. Set real values for each environment
separately (development, preview, production):

| Variable | Side | Purpose |
| --- | --- | --- |
| `SUPABASE_URL` | server | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | server | Trusted backend database access |
| `SUPABASE_ANON_KEY` | server | Staff routes running as the signed-in user (RLS) |
| `NIXI_API_KEY` | server | Bearer key for `/api/nixi/*` (32+ characters) |
| `OTP_HMAC_SECRET` | server | HMAC key for OTP code hashes and registration limits (32+ characters) |
| `RATE_LIMIT_SECRET` | server | Optional separate HMAC key for API rate limits (falls back to `OTP_HMAC_SECRET`) |
| `GROQ_API_KEY`, `GROQ_MODEL` | server | AI for Nixi's website chat (model is optional) |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | server | Text-to-speech provider |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `EMAIL_FROM` | server | Booking email sender |
| `CRON_SECRET` | server | Protects `/api/notifications/retry` (16+ characters) |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | browser | Login and RLS-protected reads |
| `NEXT_PUBLIC_SITE_URL` | browser | Optional site origin for CSP and Origin checks |
| `TRUST_PROXY` | server | Set to `1` only behind a trusted proxy that sets `x-forwarded-for` |
| `NIXI_CLINIC_ID`, `NIVARA_URL`, `NIXI_TIMEZONE` | MCP only | Local MCP server configuration |

### Apply database migrations

Apply new migrations before deploying the code that uses them:

```sh
supabase db push
# or run the SQL files in supabase/migrations/ in order from the SQL editor
```

The latest security migration is `supabase/migrations/20261229000000_api_rate_limits.sql`.
The admin assistant needs `supabase/migrations/20261230000000_admin_assistant.sql` (read-only
reporting functions and indexes for `/api/admin/nixi`). Conversation monitoring needs
`supabase/migrations/20261231000000_conversation_monitoring.sql` (chat transcript tables, RLS,
read functions and Realtime).

### Production environment separation on Vercel

- Put production secrets only in the Production environment. Do not share them with Preview
  or Development.
- Use a separate Supabase project for production and development where possible.
- Do not enable debug mode or verbose error output in production.
- Enable GitHub secret scanning and push protection for the repository.
- Enable Dependabot alerts and security updates. `SECURITY.yml` runs CodeQL, gitleaks,
  typecheck, build, tests and `npm audit` on every pull request.

## Key rotation

Rotate a credential immediately if it may have leaked. Deleting it from the latest commit is
not enough when Git history holds it.

1. Generate a new random value (32+ characters for `NIXI_API_KEY`, `OTP_HMAC_SECRET`,
   `RATE_LIMIT_SECRET`; 16+ for `CRON_SECRET`).
2. Update the value in the hosting provider's protected environment store.
3. Redeploy so the new value is active.
4. Revoke the old credential at the provider (Supabase service-role/anon key, ElevenLabs key,
   Gmail app password, etc.).
5. For Supabase keys: reset the JWT secret or rotate API keys in the Supabase dashboard. This
   signs out staff sessions and invalidates the old keys.
6. Check logs for misuse during the exposure window.

For a secret committed to Git, after rotating it, clean history with a tool such as
`git filter-repo` or the GitHub secret scanning "Revoke and clean" flow. History rewriting is
destructive; get approval and coordinate with the team first. Never rewrite shared history
without a backup.

### OTP secret rotation caveat

`OTP_HMAC_SECRET` hashes identity codes. Rotating it invalidates challenges created in the
last five minutes and existing registration rate-limit hashes. Pending OTP codes must be
requested again. No stored plaintext code exists.

## Authentication and authorization

- Staff sign in through Supabase Auth. The browser sends the access token as a Bearer token to
  staff routes. Routes verify it with `supabase.auth.getUser(token)` before any work.
- Staff routes check clinic membership and role in the database. Privileged reads and writes
  also run through RLS using the user's own token (anon key), never the service-role key.
- `NIXI_API_KEY` is a server-to-server credential for the Nixi booking routes and the local
  MCP server. It is never sent to a browser. It can only create pending requests; a clinic
  staff member must still accept them.
- The browser never supplies its own `user_id`, `clinic_id` membership or role as trusted input.
  Each request re-checks membership for the claimed clinic.
- Supabase Auth stores the session in browser storage as the official SDK does. There is no
  custom session cookie. State-changing routes use Bearer tokens, not cookies, and reject
  cross-origin `Origin` headers. If cookie-based sessions are added later, add CSRF tokens and
  use `HttpOnly`, `Secure`, `SameSite` cookies.
- Row Level Security is enabled on every table in `public`. Tenant isolation (clinic-level)
  is enforced by RLS policies and checked inside database functions.
- OTP codes: 6 digits, stored only as HMAC-SHA256 hashes, expire after 5 minutes, allow 5
  attempts, are single-use, are time-limited to 3 per appointment per hour, and replies are
  generic so callers cannot learn whether a booking matched. Codes are never returned in
  responses or written to logs.

## API endpoint controls

- JSON-only endpoints check `Content-Type`, reject bodies over the limit (`413`), reject
  unexpected origins (`403`), validate input types, formats and UUIDs, and return generic
  errors without database details (`Cache-Control: no-store`).
- Rate limits are stored in Supabase (`public.consume_rate_limit`), so they apply across
  serverless instances. Key identifiers are HMAC-hashed before storage.
  - `/api/nixi/tts`: 20 requests per minute per IP; fails closed in production.
  - `/api/nixi/chat` (public): 20 per minute per IP and 1,000 per day for the site; fails closed.
  - `/api/nixi/chat/request` (public): 20 per hour per IP, 5 per hour per email address and 100
    per hour for the site; fails closed.
  - `/api/admin/nixi` (owner/admin only): 30 per minute per signed-in user; fails closed. Reports
    run as the signed-in user with the anon key, so RLS and the `admin_*` database functions
    check owner/admin access again. The AI gets fixed read-only tools and never receives SQL
    access or the clinic id. It can only create a pending request.
  - `/api/nixi/requests`, `/api/nixi/requests/verified`: 120 per minute per API key.
  - `/api/nixi/identity/start`: 60 per minute; `/api/nixi/identity/confirm`: 120 per minute.
  - `/api/nixi/directory`, `/api/nixi/slots`: 600 per minute.
  - Staff routes: 60-120 per minute per signed-in token.
  - `/api/register`: 5 attempts per hour per IP (existing database limiter).
- Forwarded IP headers are trusted only on Vercel (`x-vercel-forwarded-for`) or when
  `TRUST_PROXY=1` is set behind a trusted proxy. Without a trusted header, all such requests
  share one bucket.
- Security headers (CSP, HSTS, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`,
  `Permissions-Policy`, `Cross-Origin-Opener-Policy`) are set in `next.config.ts`.
- React escapes rendered content. The application does not use `dangerouslySetInnerHTML` and
  does not build HTML from user text.

## Logging and privacy

- Error logs contain only an error code or a request/row identifier, never names, phone
  numbers, OTP codes, tokens or credentials.
- Security events (failed verification, rate-limit blocks, membership changes, identity
  verification) are recorded in the append-only audit tables `security_audit` and
  `decision_audit`, readable by clinic owners/admins.
- Nixi's website chat sends the conversation to Groq. The name, phone and email go in a
  form that is sent only to this site, and phone numbers or emails typed into the chat are removed
  first. Names and health details typed into the chat are not removed, so use made-up patients
  in the demo, and turn on Zero Data Retention in Groq's Data Controls.
- Website chat transcripts are saved from `20261231000000_conversation_monitoring.sql` onward in
  `conversations` and `conversation_messages`. They hold the customer's messages, Nixi's replies,
  a booking-form choice and the form's name, phone and email. The admin assistant gets only
  masked summaries and links; full transcripts stay behind owner/admin RLS on `/conversations`.
  No AI prompt, key, token or OTP code is saved. Messages are never editable through the app.
  Review transcript retention with clinic owners and delete old conversations when no longer needed.
- Collect only the fields needed for booking: name, phone, optional email, clinic, doctor,
  time. Email is used only for booking notifications.
- Retention: pending requests expire after 24 hours; rate-limit rows are deleted after 48
  hours. Review retention of patient records, call logs and registrations with the clinic
  owners and delete rows that are no longer needed.

## Reporting a security vulnerability

Do not open a public issue for a security problem. Contact the project maintainers privately
(listed on the GitHub repository) with a description, reproduction steps and impact. Do not
include real patient data or live credentials. Allow time for a fix before public disclosure.

## Deployment security checklist

- [ ] `.env.local` and other local env files are not tracked (`git ls-files | grep -i env`).
- [ ] Production secrets exist only in the Production environment on Vercel.
- [ ] Preview and Development use separate/test credentials, not production secrets.
- [ ] `SUPABASE_SERVICE_ROLE_KEY`, `NIXI_API_KEY`, `OTP_HMAC_SECRET`, `RATE_LIMIT_SECRET`,
      `CRON_SECRET`, `ELEVENLABS_API_KEY` and Gmail credentials are set on the server only.
- [ ] `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` match the production
      Supabase project.
- [ ] Database migrations are applied, including `20261229000000_api_rate_limits.sql`,
      `20261230000000_admin_assistant.sql` and `20261231000000_conversation_monitoring.sql`.
- [ ] RLS is enabled on every table (`supabase/inspect/security_checks.sql`, query 1 returns 0 rows).
- [ ] No SECURITY DEFINER function is executable by `anon` or `public` unless intended.
- [ ] HTTPS is enforced in production. HSTS is set by `next.config.ts`.
- [ ] GitHub secret scanning, push protection, Dependabot and CodeQL are enabled.
- [ ] The `Security checks` workflow passes on the release commit.
- [ ] `npm audit --omit=dev --audit-level=high` reports no high or critical issues.
- [ ] `/api/nixi/tts` returns `429` after repeated requests from one IP.
- [ ] `GET /api/notifications/retry` without the `CRON_SECRET` returns `401`.
- [ ] Anonymous requests to `/api/appointment-requests` return `401`, and a public user cannot
      read patient data.
- [ ] Supabase Auth email confirmation is enabled for production.
- [ ] Database backups and point-in-time recovery are enabled; restore has been tested.
- [ ] Logs do not contain OTP codes, tokens, passwords or full phone numbers.
