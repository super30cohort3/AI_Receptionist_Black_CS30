# Booking backend

## Server environment variables
`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`, `NIXI_API_KEY`, `OTP_HMAC_SECRET`.
The last two are random strings of 32 or more characters. None may be exposed to a browser.

The login pages also need `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (the same URL and
anon key). These two are public by design: RLS decides what each signed-in person can read.

## Joining a clinic
New organisation: `/join` creates the login and calls `create_clinic`. Staff: an owner or admin makes a
one-time code on `/team` (`create_staff_invite`), and the person uses it on `/login` (`accept_staff_invite`). They get no access until an owner or admin confirms
them (`list_join_requests`, `review_join_request`). Only the owner can confirm an admin.

## Doctor slots
A new doctor is asked for their weekly slots before anything else. `save_doctor_slots` replaces the week in
`doctor_availability`, which can hold several blocks a day, and clears the lunch break, because a break is a slot
that is not chosen. `/slots` shows every doctor's slots for one day (`get_day_slots`). Doctors see only their own.

## Nixi routes (`Authorization: Bearer <NIXI_API_KEY>`, POST)
| Route | Body |
|---|---|
| `/api/nixi/clinics` | none; lists every clinic's name, city and doctors' names |
| `/api/nixi/directory` | `clinicId` |
| `/api/nixi/slots` | `clinicId`, `doctorId`, `date` |
| `/api/nixi/requests` | `clinicId`, `doctorId`, `patientName`, `patientPhone`, `patientEmail`, `proposedStart`, `serviceId?` |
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

## Booking emails
Apply `20261228000000_email_notifications.sql` BEFORE deploying this code.
Set `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `EMAIL_FROM` and `CRON_SECRET` (16 or more random characters) on the server.

| Event | Patient | Clinic owner's login email |
|---|---|---|
| Request created | "Pending" acknowledgement | New request |
| Accepted or rejected | Decision | None |

Emails are queued in `notification_outbox` and sent after each booking request. Failed ones are retried by
the next booking action, or by `GET /api/notifications/retry` with `Authorization: Bearer <CRON_SECRET>`.
Schedule that call every few minutes in production. After five attempts a row is marked `failed`; to retry it,
set `status='pending'`, `attempts=0` in the SQL editor. A crash between sending and recording can repeat one email.

## Admin assistant (`POST /api/admin/nixi`)

Nixi's admin-side chat reports on clinic operations for owners and admins. The browser sends
`Authorization: Bearer <Supabase access token>`, `clinicId` and the admin/Nixi message list to
`POST /api/admin/nixi`. Apply `20261230000000_admin_assistant.sql` BEFORE deploying.
The route runs as the signed-in user with the anon key. `admin_clinic_context` and
`admin_assistant_report` check for the owner or admin role, and the AI calls only fixed
read-only tools (no SQL, no clinic id in tool arguments). `GROQ_API_KEY` is required.
Metrics the database does not store (unanswered questions, a full language split, response times,
feedback, human handoffs) are always reported as "not recorded". `find_conversations` returns
saved chat summaries and links to the Conversations page.

## Conversation monitoring (`/conversations`)

Owners and admins can read the real website chats between customers and Nixi on `/conversations`
(also linked in the staff top bar). Apply `20261231000000_conversation_monitoring.sql` BEFORE
deploying. The migration adds `conversations` and `conversation_messages`, read functions
(`admin_list_conversations`, `admin_get_conversation`, `admin_find_conversations`) and Realtime
for both tables.

- Messages are saved in `/api/nixi/chat` at the point where the customer message arrives and after
  Nixi's real reply succeeds. A failed AI call saves the customer message only. Nothing is saved
  when `GROQ_API_KEY` is missing or the database is down; the customer chat works as before.
- A retried chat request with the same `messageId` does not save the message twice, and returns
  the saved reply.
- `/api/nixi/chat/request` links the booking request and the form's contact details to the
  conversation, but only when the chat showed that clinic's booking form. It adds a system event;
  it never puts the name, phone or email inside message text.
- Every query checks for the owner or admin role of the clinic. Conversations with no clinic yet
  are not visible to any clinic. RLS on both tables allows select for owners and admins only;
  writes come only from the server with the service role key. The page cannot edit or delete
  messages.
- Status: `active` = a message in the last 30 minutes; `inactive` = quiet for longer (not called
  abandoned or completed); `completed` = the linked booking request was accepted (set by a
  trigger on `pending_changes`). `escalated` is reserved for a future human handoff. Language is
  the script type of customer messages only: `hindi` (Devanagari) or `roman` (English/Hinglish).
  Older chats before this migration were not saved.
- `/api/nixi/chat` accepts optional `conversationId` and `messageId` and returns `conversationId`;
  the Nixi page sends them.
