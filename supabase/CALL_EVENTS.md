# Call events (for the telephony backend)

The dashboard at /calls reads `call_logs`. The telephony webhook, server side with the service role key,
writes one row per call, upserted on `provider_call_id`. Verify the provider's webhook signature first.

| Event | Set |
|---|---|
| Ringing | status=incoming, clinic_id, caller_phone, helpline_phone (the number dialled), call_time |
| Answering | status=connecting |
| Answered | status=connected, answered_at |
| Finished | status=ended, ended_at, duration_seconds (from answered_at), outcome if known |
| Could not connect | status=failed, ended_at |

Ignore late events that would move a finished call back to a live status.
