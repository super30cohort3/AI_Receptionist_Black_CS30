-- Live call state for the call dashboard. Existing rows keep a null status (finished).
alter table public.call_logs
  add column status text check (status in ('incoming','connecting','connected','ended','failed')),
  add column provider_call_id text unique,
  add column helpline_phone text,
  add column answered_at timestamptz,
  add column ended_at timestamptz,
  add column outcome text check (outcome in ('booked','enquiry','disconnected','unresolved'));
grant select, insert, update on public.call_logs to service_role;
alter publication supabase_realtime add table public.call_logs;
