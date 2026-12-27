-- ============================================================
-- NIVARA: corrections on top of 20261226170000_clinic_core.sql
-- The core migration is left unchanged. If existing clinic data
-- breaks a new rule, this migration fails and rolls back.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- 1. Sixty-minute appointments -------------------------------
alter table public.services
  alter column duration_minutes set default 60,
  add constraint services_60_minutes check (duration_minutes = 60);
alter table public.appointments
  add constraint appointments_60_minutes
  check (ends_at - starts_at = interval '60 minutes');
alter table public.pending_changes
  add constraint pending_changes_slot_shape check (
    case when request_type = 'cancel'
      then proposed_start is null and proposed_end is null
      else coalesce(proposed_end - proposed_start = interval '60 minutes', false)
    end);

-- 2. Lunch breaks, separate from working hours ----------------
create table public.doctor_lunch_breaks (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null,
  doctor_id uuid not null,
  weekday smallint not null check (weekday between 0 and 6),
  starts_at time not null,
  ends_at time not null,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  foreign key (doctor_id, clinic_id)
    references public.doctors(id, clinic_id) on delete cascade,
  unique (doctor_id, weekday)
);
alter table public.doctor_lunch_breaks enable row level security;

create policy lunch_read on public.doctor_lunch_breaks for select to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
       or private.is_assigned_doctor(clinic_id, doctor_id));
create policy lunch_write on public.doctor_lunch_breaks for all to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin'])
       or private.is_assigned_doctor(clinic_id, doctor_id))
with check (private.has_clinic_role(clinic_id, array['owner','admin'])
       or private.is_assigned_doctor(clinic_id, doctor_id));

-- Doctors see only their own schedule.
drop policy availability_read_member on public.doctor_availability;
create policy availability_read_member on public.doctor_availability
for select to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
       or private.is_assigned_doctor(clinic_id, doctor_id));

-- 6. Doctor logins must hold a doctor membership --------------
do $$ begin
  if exists (select 1 from public.doctors d where d.user_id is not null and not exists (
      select 1 from public.memberships m
      where m.clinic_id = d.clinic_id and m.user_id = d.user_id and m.role = 'doctor')) then
    raise exception 'Some doctors are linked to users without doctor membership';
  end if;
end $$;

create function private.check_doctor_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null then
    -- Lock the membership so it cannot be removed while we link to it.
    perform 1 from public.memberships
    where clinic_id = new.clinic_id and user_id = new.user_id and role = 'doctor'
    for share;
    if not found then
      raise exception 'Doctor login must belong to a doctor member of this clinic';
    end if;
  end if;
  return new;
end $$;
create trigger doctors_check_link
  before insert or update of user_id, clinic_id on public.doctors
  for each row execute function private.check_doctor_link();

create function private.unlink_doctor() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or new.role <> 'doctor' then
    update public.doctors set user_id = null, active = false
    where clinic_id = old.clinic_id and user_id = old.user_id;
  end if;
  return null;
end $$;
create trigger memberships_unlink_doctor
  after delete or update of role on public.memberships
  for each row execute function private.unlink_doctor();

-- One person cannot be booked twice across clinics ------------
alter table public.appointments add column doctor_user_id uuid;
update public.appointments a set doctor_user_id = d.user_id
from public.doctors d where d.id = a.doctor_id;

create function private.set_doctor_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  select user_id into new.doctor_user_id from public.doctors where id = new.doctor_id;
  return new;
end $$;
create trigger appointments_set_doctor_user
  before insert or update of doctor_id on public.appointments
  for each row execute function private.set_doctor_user();

-- A newly linked login takes over that doctor's appointments.
-- Unlinking keeps the old value, so the protection stays.
create function private.sync_doctor_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null then
    update public.appointments set doctor_user_id = new.user_id
    where doctor_id = new.id;
  end if;
  return null;
end $$;
create trigger doctors_sync_user after update of user_id on public.doctors
  for each row execute function private.sync_doctor_user();

alter table public.appointments add constraint appointments_no_person_overlap
  exclude using gist (doctor_user_id with =, tstzrange(starts_at, ends_at, '[)') with &&)
  where (status = 'confirmed' and doctor_user_id is not null);

-- Pending holds expire, decisions are audited ------------------
alter table public.pending_changes
  add column expires_at timestamptz not null default now() + interval '24 hours';
create unique index pending_one_per_appointment
  on public.pending_changes(appointment_id)
  where status = 'pending' and appointment_id is not null;

create table public.decision_audit (
  id bigint generated always as identity primary key,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  request_id uuid not null,
  appointment_id uuid,
  actor_id uuid not null,
  actor_role text not null,
  decision text not null,
  created_at timestamptz not null default now()
);
alter table public.decision_audit enable row level security;
create policy audit_read_admin on public.decision_audit for select to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));

-- 3, 4. One rule for "can this hour be booked?" ----------------
-- Serialises bookings and schedule changes for one person.
create function private.lock_doctor(p_doctor_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(coalesce(user_id, id)::text, 0))
  from public.doctors where id = p_doctor_id;
end $$;

create function private.lock_schedule_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    perform private.lock_doctor(old.doctor_id);
    return old;
  end if;
  perform private.lock_doctor(new.doctor_id);
  return new;
end $$;
create trigger availability_lock before insert or update or delete
  on public.doctor_availability for each row execute function private.lock_schedule_change();
create trigger lunch_lock before insert or update or delete
  on public.doctor_lunch_breaks for each row execute function private.lock_schedule_change();

-- Returns null when the hour is bookable, otherwise the reason.
create function private.slot_problem(
  p_clinic_id uuid, p_doctor_id uuid, p_start timestamptz,
  p_ignore_appointment uuid, p_check_holds boolean
) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v_tz text;
  v_user uuid;
  v_end timestamptz := p_start + interval '60 minutes';
  v_from timestamp;
  v_to timestamp;
begin
  select c.timezone, d.user_id into v_tz, v_user
  from public.doctors d join public.clinics c on c.id = d.clinic_id
  where d.id = p_doctor_id and d.clinic_id = p_clinic_id and d.active;
  if not found then return 'Selected doctor is unavailable'; end if;
  if p_start is null or p_start <= now() then return 'Appointment must be in the future'; end if;

  v_from := p_start at time zone v_tz;
  v_to := v_end at time zone v_tz;

  if v_from::date <> v_to::date or not exists (
    select 1 from public.doctor_availability a
    where a.doctor_id = p_doctor_id and a.weekday = extract(dow from v_from)
      and v_from::time >= a.starts_at and v_to::time <= a.ends_at
  ) then return 'Appointment is outside the doctor working hours'; end if;

  if exists (
    select 1 from public.doctor_lunch_breaks b
    where b.doctor_id = p_doctor_id and b.weekday = extract(dow from v_from)
      and v_from::time < b.ends_at and v_to::time > b.starts_at
  ) then return 'Appointment overlaps the doctor lunch break'; end if;

  if exists (
    select 1 from public.appointments a
    where (a.doctor_id = p_doctor_id or a.doctor_user_id = v_user)
      and a.status = 'confirmed' and a.id is distinct from p_ignore_appointment
      and a.starts_at < v_end and a.ends_at > p_start
  ) then return 'That time is already booked'; end if;

  if p_check_holds and exists (
    select 1 from public.pending_changes r
    left join public.appointments a on a.id = r.appointment_id
    join public.doctors d on d.id = coalesce(r.doctor_id, a.doctor_id)
    where (d.id = p_doctor_id or d.user_id = v_user)
      and r.status = 'pending' and r.expires_at > now()
      and r.proposed_start < v_end and r.proposed_end > p_start
  ) then return 'That time is held by a pending request'; end if;

  return null;
end $$;

-- Slots Nixi may offer on a given clinic-local date.
create function public.get_available_slots(p_clinic_id uuid, p_doctor_id uuid, p_date date)
returns table (slot_start timestamptz, slot_end timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null
     and not private.has_clinic_role(p_clinic_id, array['owner','admin','receptionist'])
     and not private.is_assigned_doctor(p_clinic_id, p_doctor_id) then
    raise exception 'Not authorized';
  end if;

  return query
  with hours as (
    select a.starts_at as s, a.ends_at as e, b.starts_at as bs, b.ends_at as be
    from public.doctor_availability a
    left join public.doctor_lunch_breaks b
      on b.doctor_id = a.doctor_id and b.weekday = a.weekday
    where a.clinic_id = p_clinic_id and a.doctor_id = p_doctor_id
      and a.weekday = extract(dow from p_date)
  ), windows as (
    -- Hourly slots restart after lunch.
    select s, least(e, coalesce(bs, e)) as e from hours
    union all
    select greatest(s, be), e from hours where be is not null
  ), candidates as (
    select distinct (g at time zone c.timezone) as st
    from windows w
    cross join public.clinics c
    cross join lateral generate_series(
      p_date + w.s, p_date + w.e - interval '60 minutes', interval '60 minutes') g
    where c.id = p_clinic_id and w.e > w.s
  )
  select st, st + interval '60 minutes' from candidates
  where private.slot_problem(p_clinic_id, p_doctor_id, st, null, true) is null
  order by st;
end $$;

-- 11. Requests are created only through this function -----------
create function public.create_change_request(
  p_clinic_id uuid,
  p_request_type text,
  p_patient_name text,
  p_patient_phone text,
  p_appointment_id uuid default null,
  p_doctor_id uuid default null,
  p_service_id uuid default null,
  p_proposed_start timestamptz default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_appointment public.appointments%rowtype;
  v_doctor_id uuid := p_doctor_id;
  v_problem text;
  v_id uuid;
begin
  -- No user means the trusted server (Nixi); only it and owner/admin may call.
  if (select auth.uid()) is not null
     and not private.has_clinic_role(p_clinic_id, array['owner','admin']) then
    raise exception 'Not authorized to create requests';
  end if;
  if p_request_type is null or p_request_type not in ('new','reschedule','cancel') then
    raise exception 'Invalid request type';
  end if;
  if nullif(trim(p_patient_name), '') is null
     or coalesce(p_patient_phone, '') !~ '^\+?[0-9]{10,15}$' then
    raise exception 'Patient name and a valid phone number are required';
  end if;

  update public.pending_changes set status = 'expired'
  where clinic_id = p_clinic_id and status = 'pending' and expires_at <= now();

  if p_request_type = 'new' then
    if p_appointment_id is not null or p_doctor_id is null or p_proposed_start is null then
      raise exception 'A new request needs a doctor and time, and no appointment';
    end if;
  else
    select a.* into v_appointment
    from public.appointments a
    join public.patients p on p.id = a.patient_id
    where a.id = p_appointment_id and a.clinic_id = p_clinic_id
      and a.status = 'confirmed' and a.starts_at > now()
      and p.phone = p_patient_phone;
    if not found then
      raise exception 'No upcoming appointment matches these details';
    end if;
    if p_request_type = 'cancel' then
      if p_proposed_start is not null or p_doctor_id is not null or p_service_id is not null then
        raise exception 'A cancellation cannot change doctor, service or time';
      end if;
    else
      if p_proposed_start is null then raise exception 'A new time is required'; end if;
      v_doctor_id := coalesce(p_doctor_id, v_appointment.doctor_id);
    end if;
  end if;

  if p_service_id is not null and not exists (
    select 1 from public.services
    where id = p_service_id and clinic_id = p_clinic_id and active) then
    raise exception 'Selected service is unavailable';
  end if;

  if p_request_type <> 'cancel' then
    perform private.lock_doctor(v_doctor_id);
    v_problem := private.slot_problem(
      p_clinic_id, v_doctor_id, p_proposed_start, p_appointment_id, true);
    if v_problem is not null then raise exception '%', v_problem; end if;
  end if;

  insert into public.pending_changes(
    clinic_id, request_type, appointment_id, patient_name, patient_phone,
    doctor_id, service_id, proposed_start, proposed_end, expires_at)
  values (
    p_clinic_id, p_request_type, p_appointment_id, trim(p_patient_name), p_patient_phone,
    v_doctor_id, p_service_id, p_proposed_start, p_proposed_start + interval '60 minutes',
    least(now() + interval '24 hours', coalesce(p_proposed_start, v_appointment.starts_at)))
  returning id into v_id;
  return v_id;
end $$;

create function public.expire_pending_changes() returns integer
language sql security definer set search_path = '' as $$
  with done as (
    update public.pending_changes set status = 'expired'
    where status = 'pending' and expires_at <= now()
    returning 1)
  select count(*)::integer from done;
$$;

-- 5. Doctor visibility follows the CURRENT appointment ---------
create or replace function private.doctor_can_access_request(
  p_clinic_id uuid, p_doctor_id uuid, p_appointment_id uuid
) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.is_assigned_doctor(p_clinic_id,
    case when p_appointment_id is null then p_doctor_id
    else (select a.doctor_id from public.appointments a
          where a.id = p_appointment_id and a.clinic_id = p_clinic_id) end);
$$;

create or replace function private.doctor_can_access_patient(
  p_clinic_id uuid, p_patient_id uuid
) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.appointments a
    where a.clinic_id = p_clinic_id and a.patient_id = p_patient_id
      and a.status <> 'cancelled'
      and private.is_assigned_doctor(a.clinic_id, a.doctor_id));
$$;

-- 4, 5, 10. Approval ------------------------------------------
create or replace function public.review_pending_change(p_request_id uuid, p_decision text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_request public.pending_changes%rowtype;
  v_appointment public.appointments%rowtype;
  v_patient_id uuid;
  v_appointment_id uuid;
  v_doctor_id uuid;
  v_role text;
  v_problem text;
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  if p_decision is null or p_decision not in ('accepted','rejected') then
    raise exception 'Decision must be accepted or rejected';
  end if;

  select * into v_request from public.pending_changes
  where id = p_request_id for update;
  if not found then raise exception 'Request not found'; end if;

  if v_request.appointment_id is not null then
    select * into v_appointment from public.appointments
    where id = v_request.appointment_id and clinic_id = v_request.clinic_id
    for update;
  end if;

  select role into v_role from public.memberships
  where clinic_id = v_request.clinic_id and user_id = (select auth.uid());

  -- A doctor must hold the current appointment (or be named on a new one).
  if v_role is null or v_role not in ('owner','admin') then
    if not private.is_assigned_doctor(v_request.clinic_id,
         case when v_request.request_type = 'new' then v_request.doctor_id
              else v_appointment.doctor_id end) then
      raise exception 'Only the assigned doctor or clinic management can review this request';
    end if;
  end if;

  if v_request.status <> 'pending' then
    raise exception 'This request has already been reviewed';
  end if;
  if v_request.expires_at <= now() then
    raise exception 'This request has expired';
  end if;

  if p_decision = 'accepted' then
    if v_request.request_type <> 'new'
       and (v_appointment.status is distinct from 'confirmed'
            or v_appointment.starts_at <= now()) then
      raise exception 'Appointment is no longer active';
    end if;

    if v_request.request_type <> 'cancel' then
      v_doctor_id := coalesce(v_request.doctor_id, v_appointment.doctor_id);

      -- Moving a patient to a different doctor is a management decision.
      if v_request.request_type = 'reschedule'
         and v_doctor_id <> v_appointment.doctor_id
         and v_role not in ('owner','admin') then
        raise exception 'Only clinic management can approve a change of doctor';
      end if;

      if v_request.service_id is not null and not exists (
        select 1 from public.services
        where id = v_request.service_id and clinic_id = v_request.clinic_id and active) then
        raise exception 'Selected service is unavailable';
      end if;

      perform private.lock_doctor(v_doctor_id);
      v_problem := private.slot_problem(v_request.clinic_id, v_doctor_id,
        v_request.proposed_start, v_request.appointment_id, false);
      if v_problem is not null then raise exception '%', v_problem; end if;
    end if;

    if v_request.request_type = 'new' then
      -- Family members often share a phone, so match the name too.
      perform pg_advisory_xact_lock(hashtextextended(
        v_request.clinic_id::text || v_request.patient_phone, 1));
      select id into v_patient_id from public.patients
      where clinic_id = v_request.clinic_id and phone = v_request.patient_phone
        and lower(trim(full_name)) = lower(trim(v_request.patient_name))
      order by created_at desc limit 1;
      if v_patient_id is null then
        insert into public.patients(clinic_id, full_name, phone)
        values (v_request.clinic_id, v_request.patient_name, v_request.patient_phone)
        returning id into v_patient_id;
      end if;

      insert into public.appointments(
        clinic_id, patient_id, doctor_id, service_id, starts_at, ends_at, status)
      values (v_request.clinic_id, v_patient_id, v_doctor_id, v_request.service_id,
        v_request.proposed_start, v_request.proposed_end, 'confirmed')
      returning id into v_appointment_id;
    elsif v_request.request_type = 'reschedule' then
      update public.appointments
      set doctor_id = v_doctor_id,
          service_id = coalesce(v_request.service_id, service_id),
          starts_at = v_request.proposed_start,
          ends_at = v_request.proposed_end
      where id = v_appointment.id
      returning id into v_appointment_id;
    else
      update public.appointments set status = 'cancelled'
      where id = v_appointment.id
      returning id into v_appointment_id;
    end if;
  end if;

  update public.pending_changes
  set status = p_decision, reviewed_at = now(), reviewed_by = (select auth.uid())
  where id = p_request_id;

  insert into public.decision_audit(
    clinic_id, request_id, appointment_id, actor_id, actor_role, decision)
  values (v_request.clinic_id, p_request_id,
    coalesce(v_appointment_id, v_request.appointment_id),
    (select auth.uid()), coalesce(v_role, 'doctor'), p_decision);

  return v_appointment_id;
end $$;

-- 7. Column-level permissions ---------------------------------
revoke insert, update on public.profiles, public.clinics, public.doctors,
  public.services, public.doctor_availability, public.patients from authenticated;
grant insert (id, full_name, phone), update (full_name, phone)
  on public.profiles to authenticated;
grant update (name, city, phone, timezone) on public.clinics to authenticated;
grant insert (clinic_id, user_id, name, specialization, active),
      update (user_id, name, specialization, active) on public.doctors to authenticated;
grant insert (clinic_id, name, duration_minutes, active),
      update (name, duration_minutes, active) on public.services to authenticated;
grant insert (clinic_id, doctor_id, weekday, starts_at, ends_at),
      update (weekday, starts_at, ends_at) on public.doctor_availability to authenticated;
grant insert (clinic_id, full_name, phone), update (full_name, phone)
  on public.patients to authenticated;

create function private.check_timezone() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from pg_catalog.pg_timezone_names where name = new.timezone) then
    raise exception 'Invalid timezone';
  end if;
  return new;
end $$;
create trigger clinics_check_timezone before insert or update of timezone on public.clinics
  for each row execute function private.check_timezone();

revoke all on public.doctor_lunch_breaks, public.decision_audit
  from public, anon, authenticated, service_role;
grant select, delete on public.doctor_lunch_breaks to authenticated;
grant insert (clinic_id, doctor_id, weekday, starts_at, ends_at),
      update (weekday, starts_at, ends_at) on public.doctor_lunch_breaks to authenticated;
grant all on public.doctor_lunch_breaks to service_role;
grant select on public.decision_audit to authenticated, service_role;

-- Nixi's server key cannot write bookings or requests directly.
revoke insert, update, delete, truncate
  on public.appointments, public.pending_changes from service_role;

-- Function permissions. Supabase grants new functions to API roles by default.
revoke all on function
  private.check_doctor_link(), private.unlink_doctor(), private.set_doctor_user(),
  private.sync_doctor_user(), private.lock_doctor(uuid), private.lock_schedule_change(),
  private.slot_problem(uuid, uuid, timestamptz, uuid, boolean), private.check_timezone()
  from public, anon, authenticated;
revoke all on function
  public.get_available_slots(uuid, uuid, date),
  public.create_change_request(uuid, text, text, text, uuid, uuid, uuid, timestamptz),
  public.expire_pending_changes()
  from public, anon, authenticated;
grant execute on function
  public.get_available_slots(uuid, uuid, date),
  public.create_change_request(uuid, text, text, text, uuid, uuid, uuid, timestamptz)
  to authenticated, service_role;
grant execute on function public.expire_pending_changes() to service_role;

commit;
