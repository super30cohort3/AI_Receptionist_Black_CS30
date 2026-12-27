# Booking backend

## Server environment variables
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `NIXI_API_KEY`, `OTP_HMAC_SECRET`.
The last two are random strings of 32 or more characters. None may be exposed to a browser.

The login pages also need `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (the same URL and
anon key). These two are public by design: RLS decides what each signed-in person can read.

## Joining a clinic
New organisation: `/join` creates the login and calls `create_clinic`. Staff: an owner or admin makes a
one-time code on `/team` (`create_staff_invite`), and the person uses it on `/login` (`accept_staff_invite`).

## Nixi routes (`Authorization: Bearer <NIXI_API_KEY>`, POST)
| Route | Body |
|---|---|
| `/api/nixi/directory` | `clinicId` |
| `/api/nixi/slots` | `clinicId`, `doctorId`, `date` |
| `/api/nixi/requests` | `clinicId`, `doctorId`, `patientName`, `patientPhone`, `proposedStart`, `serviceId?` |
| `/api/nixi/identity/start` | `clinicId`, `patientName`, `patientPhone`, `appointmentDate`, `action` |
| `/api/nixi/identity/confirm` | `challengeId`, `code` |
| `/api/nixi/requests/verified` | `challengeId`, `proposedStart?`, `doctorId?` |

One key covers every clinic, so it belongs only on a trusted Nixi server.

## Staff routes (`Authorization: Bearer <Supabase access token>`)
| Route | Who |
|---|---|
| `GET /api/appointment-requests?clinicId=` | Whoever RLS allows |
| `POST /api/appointment-requests` | Owner, admin, receptionist |
| `POST /api/appointment-requests/identity/start` and `/confirm` | Owner, admin, receptionist |
| `POST /api/appointment-requests/review` | Owner, admin, assigned doctor |

## OTP delivery
No provider is connected. Implement `otpSender` in `lib.nixi-api.ts` with your SMS or WhatsApp
provider. Until then both "start" routes return 503 and no code is created.

## Local check
`node supabase/tests/verify_local.mjs`. It commits test rows to the local database and never resets it.
