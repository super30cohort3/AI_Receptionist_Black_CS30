-- ============================================================
-- NIVARA: patient email and a queue of email notifications.
-- Booking, approval, expiry and audit functions are unchanged.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- A. The address given with a request ------------------------
-- Nullable, so existing rows stay valid.
alter table public.pending_changes
  add column patient_email text check (
    patient_email is null or
    (length(patient_email) <= 254 and patient_email ~ '^[^@[:space:],;<>]+@[^@[:space:],;<>]+\.[^@[:space:],;<>]+$'));

-- Nixi's new bookings. Saves the request and the address in one transaction.
create function public.create_new_request_with_email(
  p_clinic_id uuid, p_patient_name text, p_patient_phone text,
  p_doctor_id uuid, p_proposed_start timestamptz, p_patient_email text,
  p_service_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_email text := lower(trim(coalesce(p_patient_email, '')));
  v_id uuid;
begin
  if v_email = '' then raise exception 'A patient email is required'; end if;
  v_id := public.create_new_request(p_clinic_id, p_patient_name, p_patient_phone,
    p_doctor_id, p_proposed_start, p_service_id);
  update public.pending_changes set patient_email = v_email where id = v_id;
  return v_id;
end $$;

-- A reschedule or cancellation uses the address from the request that last
-- changed that same appointment. It is never taken from a phone-number match.
create function private.copy_request_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.patient_email is null and new.appointment_id is not null then
    select r.patient_email into new.patient_email
    from public.decision_audit d
    join public.pending_changes r on r.id = d.request_id
    where d.appointment_id = new.appointment_id and d.decision = 'accepted'
      and r.patient_email is not null
    order by d.id desc limit 1;
  end if;
  return new;
end $$;
create trigger pending_changes_copy_email before insert on public.pending_changes
  for each row execute function private.copy_request_email();

-- B. Email queue ---------------------------------------------
-- Rows are written in the same transaction as the booking change, so no event
-- is lost. It holds no names or addresses.
create table public.notification_outbox (
  id bigint generated always as identity primary key,
  request_id uuid not null references public.pending_changes(id) on delete cascade,
  event text not null check (event in ('requested','accepted','rejected')),
  audience text not null check (audience in ('patient','clinic')),
  status text not null default 'pending'
    check (status in ('pending','sent','skipped','failed')),
  attempts smallint not null default 0,
  next_attempt_at timestamptz not null default now(),
  sent_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  unique (request_id, event, audience)
);
create index notification_outbox_due_idx
  on public.notification_outbox(next_attempt_at) where status = 'pending';
alter table public.notification_outbox enable row level security;
revoke all on public.notification_outbox from public, anon, authenticated, service_role;
revoke all on sequence public.notification_outbox_id_seq
  from public, anon, authenticated, service_role;
grant select on public.notification_outbox to service_role;
grant update (status, sent_at, last_error, next_attempt_at)
  on public.notification_outbox to service_role;

create function private.queue_notifications() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.notification_outbox(request_id, event, audience)
    values (new.id, 'requested', 'patient'), (new.id, 'requested', 'clinic')
    on conflict do nothing;
  elsif old.status = 'pending' and new.status in ('accepted','rejected') then
    insert into public.notification_outbox(request_id, event, audience)
    values (new.id, new.status, 'patient')
    on conflict do nothing;
  end if;
  return null;
end $$;
create trigger pending_changes_queue_new after insert on public.pending_changes
  for each row execute function private.queue_notifications();
create trigger pending_changes_queue_decision after update of status on public.pending_changes
  for each row execute function private.queue_notifications();

-- Takes due rows so that two servers never send the same one at the same time.
create function public.claim_notifications(p_limit integer default 10)
returns setof public.notification_outbox
language sql security definer set search_path = '' as $$
  -- A row that used every attempt without a result is closed.
  update public.notification_outbox set status = 'failed'
  where status = 'pending' and attempts >= 5 and next_attempt_at <= now();

  update public.notification_outbox o
  set attempts = o.attempts + 1, next_attempt_at = now() + interval '5 minutes'
  where o.id in (
    select id from public.notification_outbox
    where status = 'pending' and attempts < 5 and next_attempt_at <= now()
    order by id limit p_limit
    for update skip locked)
  returning o.*;
$$;

-- C. Grants ----------------------------------------------------
revoke all on function private.copy_request_email(), private.queue_notifications()
  from public, anon, authenticated, service_role;
revoke all on function
  public.create_new_request_with_email(uuid, text, text, uuid, timestamptz, text, uuid),
  public.claim_notifications(integer)
  from public, anon, authenticated;
grant execute on function
  public.create_new_request_with_email(uuid, text, text, uuid, timestamptz, text, uuid),
  public.claim_notifications(integer)
  to service_role;

commit;
