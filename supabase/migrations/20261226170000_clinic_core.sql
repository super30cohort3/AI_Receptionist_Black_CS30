
-- ============================================================
-- NIVARA: CLINIC DATABASE CORE
-- Migration: 20261226170000_clinic_core.sql
-- Existing public.registrations table is preserved.
-- ============================================================

begin;

set local lock_timeout = '5s';

create extension if not exists btree_gist;
create schema if not exists private;

revoke all on schema private from public, anon;
grant usage on schema private to authenticated;


-- ============================================================
-- 1. PROFILES AND CLINICS
-- ============================================================

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  phone text,
  created_at timestamptz not null default now()
);

create table public.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  city text not null,
  phone text,
  timezone text not null default 'Asia/Kolkata',
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  unique (id, created_by)
);


-- ============================================================
-- 2. CLINIC MEMBERSHIPS AND ROLES
-- ============================================================

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (
    role in ('owner', 'admin', 'doctor', 'receptionist')
  ),
  created_at timestamptz not null default now(),
  unique (clinic_id, user_id),
  unique (id, clinic_id)
);


-- ============================================================
-- 3. DOCTORS AND SERVICES
-- ============================================================

create table public.doctors (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  user_id uuid references auth.users(id),
  name text not null,
  specialization text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, clinic_id),
  unique (clinic_id, user_id)
);

create table public.services (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  name text not null,
  duration_minutes integer not null check (duration_minutes > 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (id, clinic_id)
);


-- ============================================================
-- 4. DOCTOR WORKING HOURS
-- One recurring schedule per doctor per weekday.
-- weekday: Sunday = 0, Monday = 1 ... Saturday = 6.
-- ============================================================

create table public.doctor_availability (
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


-- ============================================================
-- 5. PATIENTS
-- Store minimum contact information only.
-- ============================================================

create table public.patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  full_name text not null,
  phone text not null,
  created_at timestamptz not null default now(),
  unique (id, clinic_id)
);


-- ============================================================
-- 6. CONFIRMED APPOINTMENTS
-- ============================================================

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  patient_id uuid not null,
  doctor_id uuid not null,
  service_id uuid,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  status text not null default 'confirmed'
    check (status in ('confirmed', 'completed', 'cancelled')),
  created_at timestamptz not null default now(),

  check (ends_at > starts_at),

  foreign key (patient_id, clinic_id)
    references public.patients(id, clinic_id),

  foreign key (doctor_id, clinic_id)
    references public.doctors(id, clinic_id),

  foreign key (service_id, clinic_id)
    references public.services(id, clinic_id),

  unique (id, clinic_id)
);

-- Prevent overlapping confirmed appointments for the same doctor.
alter table public.appointments
  add constraint appointments_no_doctor_overlap
  exclude using gist (
    clinic_id with =,
    doctor_id with =,
    tstzrange(starts_at, ends_at, '[)') with &&
  )
  where (status = 'confirmed');


-- ============================================================
-- 7. PENDING APPOINTMENT REQUESTS FROM NIXI
-- ============================================================

create table public.pending_changes (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,

  request_type text not null
    check (request_type in ('new', 'reschedule', 'cancel')),

  appointment_id uuid,
  patient_name text not null,
  patient_phone text not null,

  doctor_id uuid,
  service_id uuid,

  proposed_start timestamptz,
  proposed_end timestamptz,

  status text not null default 'pending'
    check (status in ('pending', 'accepted', 'rejected', 'expired')),

  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),

  check (
    (
      request_type = 'new'
      and appointment_id is null
      and doctor_id is not null
      and proposed_start is not null
      and proposed_end is not null
      and proposed_end > proposed_start
    )
    or
    (
      request_type = 'reschedule'
      and appointment_id is not null
      and proposed_start is not null
      and proposed_end is not null
      and proposed_end > proposed_start
    )
    or
    (
      request_type = 'cancel'
      and appointment_id is not null
    )
  ),

  foreign key (appointment_id, clinic_id)
    references public.appointments(id, clinic_id),

  foreign key (doctor_id, clinic_id)
    references public.doctors(id, clinic_id),

  foreign key (service_id, clinic_id)
    references public.services(id, clinic_id)
);


-- ============================================================
-- 8. CALL LOGS
-- No raw call recordings or medical details by default.
-- ============================================================

create table public.call_logs (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  caller_phone text,
  call_time timestamptz not null default now(),
  duration_seconds integer check (duration_seconds >= 0),
  summary text,
  created_at timestamptz not null default now()
);


-- ============================================================
-- 9. INDEXES
-- ============================================================

create index memberships_user_clinic_idx
  on public.memberships(user_id, clinic_id);

create index doctors_clinic_idx
  on public.doctors(clinic_id);

create index services_clinic_idx
  on public.services(clinic_id);

create index patients_clinic_idx
  on public.patients(clinic_id);

create index appointments_clinic_start_idx
  on public.appointments(clinic_id, starts_at);

create index appointments_doctor_start_idx
  on public.appointments(doctor_id, starts_at);

create index pending_changes_clinic_status_idx
  on public.pending_changes(clinic_id, status, created_at);

create index call_logs_clinic_time_idx
  on public.call_logs(clinic_id, call_time);


-- ============================================================
-- 10. PRIVATE SECURITY HELPERS
-- ============================================================

create or replace function private.has_clinic_role(
  p_clinic_id uuid,
  p_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.memberships m
    where m.clinic_id = p_clinic_id
      and m.user_id = (select auth.uid())
      and m.role = any(p_roles)
  );
$$;

create or replace function private.is_assigned_doctor(
  p_clinic_id uuid,
  p_doctor_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.doctors d
    join public.memberships m
      on m.clinic_id = d.clinic_id
     and m.user_id = d.user_id
    where d.clinic_id = p_clinic_id
      and d.id = p_doctor_id
      and d.user_id = (select auth.uid())
      and d.active
      and m.role = 'doctor'
  );
$$;

create or replace function private.doctor_can_access_patient(
  p_clinic_id uuid,
  p_patient_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.appointments a
    join public.doctors d
      on d.id = a.doctor_id
     and d.clinic_id = a.clinic_id
    join public.memberships m
      on m.clinic_id = d.clinic_id
     and m.user_id = d.user_id
    where a.clinic_id = p_clinic_id
      and a.patient_id = p_patient_id
      and d.user_id = (select auth.uid())
      and d.active
      and m.role = 'doctor'
  );
$$;

create or replace function private.doctor_can_access_request(
  p_clinic_id uuid,
  p_doctor_id uuid,
  p_appointment_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.doctors d
    join public.memberships m
      on m.clinic_id = d.clinic_id
     and m.user_id = d.user_id
    where d.clinic_id = p_clinic_id
      and d.user_id = (select auth.uid())
      and d.active
      and m.role = 'doctor'
      and d.id = coalesce(
        p_doctor_id,
        (
          select a.doctor_id
          from public.appointments a
          where a.id = p_appointment_id
            and a.clinic_id = p_clinic_id
        )
      )
  );
$$;

revoke all on function private.has_clinic_role(uuid, text[])
  from public, anon;

revoke all on function private.is_assigned_doctor(uuid, uuid)
  from public, anon;

revoke all on function private.doctor_can_access_patient(uuid, uuid)
  from public, anon;

revoke all on function private.doctor_can_access_request(uuid, uuid, uuid)
  from public, anon;

grant execute on function private.has_clinic_role(uuid, text[])
  to authenticated;

grant execute on function private.is_assigned_doctor(uuid, uuid)
  to authenticated;

grant execute on function private.doctor_can_access_patient(uuid, uuid)
  to authenticated;

grant execute on function private.doctor_can_access_request(uuid, uuid, uuid)
  to authenticated;


-- ============================================================
-- 11. SECURE CLINIC CREATION
-- Creates the clinic and its first owner atomically.
-- ============================================================

create or replace function public.create_clinic(
  p_name text,
  p_city text,
  p_phone text default null,
  p_timezone text default 'Asia/Kolkata'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid;
  v_clinic_id uuid;
  v_full_name text;
begin
  v_user_id := (select auth.uid());

  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  if nullif(trim(p_name), '') is null
     or nullif(trim(p_city), '') is null then
    raise exception 'Clinic name and city are required';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_timezone_names
    where name = p_timezone
  ) then
    raise exception 'Invalid timezone';
  end if;

  select coalesce(
    nullif(u.raw_user_meta_data ->> 'full_name', ''),
    nullif(u.raw_user_meta_data ->> 'name', ''),
    split_part(coalesce(u.email, 'Clinic owner'), '@', 1)
  )
  into v_full_name
  from auth.users u
  where u.id = v_user_id;

  insert into public.profiles(id, full_name)
  values (v_user_id, coalesce(v_full_name, 'Clinic owner'))
  on conflict (id) do nothing;

  insert into public.clinics(name, city, phone, timezone, created_by)
  values (trim(p_name), trim(p_city), p_phone, p_timezone, v_user_id)
  returning id into v_clinic_id;

  insert into public.memberships(clinic_id, user_id, role)
  values (v_clinic_id, v_user_id, 'owner');

  return v_clinic_id;
end;
$$;

revoke all on function public.create_clinic(text, text, text, text)
  from public, anon;

grant execute on function public.create_clinic(text, text, text, text)
  to authenticated;


-- ============================================================
-- 12. SECURE STAFF MANAGEMENT
-- Owners can add admins, doctors and receptionists.
-- Admins can add doctors and receptionists.
-- ============================================================

create or replace function public.add_clinic_member(
  p_clinic_id uuid,
  p_user_id uuid,
  p_role text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_membership_id uuid;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  if p_role not in ('admin', 'doctor', 'receptionist') then
    raise exception 'Invalid staff role';
  end if;

  if p_role = 'admin' then
    if not private.has_clinic_role(p_clinic_id, array['owner']) then
      raise exception 'Only the clinic owner can appoint an admin';
    end if;
  else
    if not private.has_clinic_role(p_clinic_id, array['owner','admin']) then
      raise exception 'Not authorized to manage clinic staff';
    end if;
  end if;

  insert into public.memberships(clinic_id, user_id, role)
  values (p_clinic_id, p_user_id, p_role)
  returning id into v_membership_id;

  return v_membership_id;
end;
$$;

revoke all on function public.add_clinic_member(uuid, uuid, text)
  from public, anon;

grant execute on function public.add_clinic_member(uuid, uuid, text)
  to authenticated;


-- Remove staff without allowing an admin to remove an owner or another admin.
create or replace function public.remove_clinic_member(
  p_clinic_id uuid,
  p_user_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target_role text;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  select role into v_target_role
  from public.memberships
  where clinic_id = p_clinic_id
    and user_id = p_user_id;

  if v_target_role is null then
    raise exception 'Membership not found';
  end if;

  if v_target_role = 'owner' then
    raise exception 'Owner membership cannot be removed here';
  end if;

  if v_target_role = 'admin'
     and not private.has_clinic_role(p_clinic_id, array['owner']) then
    raise exception 'Only the owner can remove an admin';
  end if;

  if v_target_role <> 'admin'
     and not private.has_clinic_role(p_clinic_id, array['owner','admin']) then
    raise exception 'Not authorized to remove staff';
  end if;

  delete from public.memberships
  where clinic_id = p_clinic_id
    and user_id = p_user_id;
end;
$$;

revoke all on function public.remove_clinic_member(uuid, uuid)
  from public, anon;

grant execute on function public.remove_clinic_member(uuid, uuid)
  to authenticated;


-- ============================================================
-- 13. ENABLE ROW LEVEL SECURITY
-- ============================================================

alter table public.profiles enable row level security;
alter table public.clinics enable row level security;
alter table public.memberships enable row level security;
alter table public.doctors enable row level security;
alter table public.services enable row level security;
alter table public.doctor_availability enable row level security;
alter table public.patients enable row level security;
alter table public.appointments enable row level security;
alter table public.pending_changes enable row level security;
alter table public.call_logs enable row level security;


-- ============================================================
-- 14. PROFILE POLICIES
-- ============================================================

create policy profiles_read_own
on public.profiles for select to authenticated
using (id = (select auth.uid()));

create policy profiles_insert_own
on public.profiles for insert to authenticated
with check (id = (select auth.uid()));

create policy profiles_update_own
on public.profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));


-- ============================================================
-- 15. CLINIC POLICIES
-- Clinic creation must use create_clinic().
-- ============================================================

create policy clinics_read_member
on public.clinics for select to authenticated
using (
  private.has_clinic_role(
    id, array['owner','admin','doctor','receptionist']
  )
);

create policy clinics_update_owner_admin
on public.clinics for update to authenticated
using (
  private.has_clinic_role(id, array['owner','admin'])
)
with check (
  private.has_clinic_role(id, array['owner','admin'])
);


-- ============================================================
-- 16. MEMBERSHIP POLICIES
-- Staff changes must use the secure RPC functions.
-- ============================================================

create policy memberships_read_authorized
on public.memberships for select to authenticated
using (
  user_id = (select auth.uid())
  or private.has_clinic_role(clinic_id, array['owner','admin'])
);


-- ============================================================
-- 17. DOCTOR POLICIES
-- ============================================================

create policy doctors_read_authorized
on public.doctors for select to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
  or user_id = (select auth.uid())
);

create policy doctors_insert_admin
on public.doctors for insert to authenticated
with check (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);

create policy doctors_update_admin
on public.doctors for update to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
)
with check (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);

create policy doctors_delete_admin
on public.doctors for delete to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);


-- ============================================================
-- 18. SERVICE POLICIES
-- ============================================================

create policy services_read_member
on public.services for select to authenticated
using (
  private.has_clinic_role(
    clinic_id, array['owner','admin','doctor','receptionist']
  )
);

create policy services_insert_admin
on public.services for insert to authenticated
with check (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);

create policy services_update_admin
on public.services for update to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
)
with check (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);

create policy services_delete_admin
on public.services for delete to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);


-- ============================================================
-- 19. DOCTOR AVAILABILITY POLICIES
-- Doctors manage their own working hours.
-- Owners/admins can manage all doctor schedules.
-- ============================================================

create policy availability_read_member
on public.doctor_availability for select to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','doctor','receptionist'])
);

create policy availability_insert_authorized
on public.doctor_availability for insert to authenticated
with check (
  private.has_clinic_role(clinic_id, array['owner','admin'])
  or private.is_assigned_doctor(clinic_id, doctor_id)
);

create policy availability_update_authorized
on public.doctor_availability for update to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
  or private.is_assigned_doctor(clinic_id, doctor_id)
)
with check (
  private.has_clinic_role(clinic_id, array['owner','admin'])
  or private.is_assigned_doctor(clinic_id, doctor_id)
);

create policy availability_delete_authorized
on public.doctor_availability for delete to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
  or private.is_assigned_doctor(clinic_id, doctor_id)
);


-- ============================================================
-- 20. PATIENT POLICIES
-- Doctors can only read patients with appointments assigned to them.
-- ============================================================

create policy patients_read_authorized
on public.patients for select to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
  or private.doctor_can_access_patient(clinic_id, id)
);

create policy patients_insert_staff
on public.patients for insert to authenticated
with check (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
);

create policy patients_update_staff
on public.patients for update to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
)
with check (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
);

create policy patients_delete_admin
on public.patients for delete to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin'])
);


-- ============================================================
-- 21. APPOINTMENT POLICIES
-- No direct client writes. Approval function performs changes.
-- ============================================================

create policy appointments_read_authorized
on public.appointments for select to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
  or private.is_assigned_doctor(clinic_id, doctor_id)
);


-- ============================================================
-- 22. PENDING REQUEST POLICIES
-- ============================================================

create policy pending_read_authorized
on public.pending_changes for select to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
  or private.doctor_can_access_request(clinic_id, doctor_id, appointment_id)
);


-- ============================================================
-- 23. CALL LOG POLICIES
-- ============================================================

create policy call_logs_read_staff
on public.call_logs for select to authenticated
using (
  private.has_clinic_role(clinic_id, array['owner','admin','receptionist'])
);


-- ============================================================
-- 24. REVOKE DIRECT CLIENT WRITES
-- ============================================================

revoke all on public.profiles,
  public.clinics,
  public.memberships,
  public.doctors,
  public.services,
  public.doctor_availability,
  public.patients,
  public.appointments,
  public.pending_changes,
  public.call_logs
from anon, authenticated;

grant select, insert, update on public.profiles to authenticated;

grant select, update on public.clinics to authenticated;

grant select on public.memberships to authenticated;

grant select, insert, update, delete
  on public.doctors, public.services
  to authenticated;

grant select, insert, update, delete
  on public.doctor_availability
  to authenticated;

grant select, insert, update, delete
  on public.patients
  to authenticated;

grant select on public.appointments,
  public.pending_changes,
  public.call_logs
to authenticated;


-- ============================================================
-- 25. SECURE APPOINTMENT APPROVAL / REJECTION
-- Owners and admins can review any request in their clinic.
-- Doctors can review requests assigned to themselves.
-- Receptionists cannot approve or reject.
-- ============================================================

create or replace function public.review_pending_change(
  p_request_id uuid,
  p_decision text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request public.pending_changes%rowtype;
  v_appointment public.appointments%rowtype;
  v_patient_id uuid;
  v_appointment_id uuid;
  v_doctor_id uuid;
  v_timezone text;
  v_local_start timestamp;
  v_local_end timestamp;
  v_weekday integer;
  v_schedule_exists boolean;
  v_is_admin boolean;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  if p_decision is null
     or p_decision not in ('accepted', 'rejected') then
    raise exception 'Decision must be accepted or rejected';
  end if;

  select *
  into v_request
  from public.pending_changes
  where id = p_request_id
  for update;

  if not found then
    raise exception 'Request not found';
  end if;

  v_is_admin := private.has_clinic_role(
    v_request.clinic_id, array['owner','admin']
  );

  if not v_is_admin then
    if v_request.request_type = 'cancel' then
      select * into v_appointment
      from public.appointments
      where id = v_request.appointment_id
        and clinic_id = v_request.clinic_id;
      v_doctor_id := v_appointment.doctor_id;
    else
      v_doctor_id := v_request.doctor_id;

      if v_request.request_type = 'reschedule'
         and v_doctor_id is null then
        select doctor_id into v_doctor_id
        from public.appointments
        where id = v_request.appointment_id
          and clinic_id = v_request.clinic_id;
      end if;
    end if;

    if not private.is_assigned_doctor(
      v_request.clinic_id, v_doctor_id
    ) then
      raise exception 'Only the assigned doctor or clinic management can review this request';
    end if;
  end if;

  if v_request.status <> 'pending' then
    raise exception 'This request has already been reviewed';
  end if;

  if p_decision = 'rejected' then
    update public.pending_changes
    set status = 'rejected',
        reviewed_at = now(),
        reviewed_by = (select auth.uid())
    where id = p_request_id;

    return null;
  end if;

  select timezone into v_timezone
  from public.clinics
  where id = v_request.clinic_id;

  if v_request.request_type in ('new', 'reschedule') then

    if v_request.request_type = 'reschedule' then
      select * into v_appointment
      from public.appointments
      where id = v_request.appointment_id
        and clinic_id = v_request.clinic_id
        and status = 'confirmed'
      for update;

      if not found then
        raise exception 'Appointment is no longer active';
      end if;

      v_doctor_id := coalesce(v_request.doctor_id, v_appointment.doctor_id);
    else
      v_doctor_id := v_request.doctor_id;
    end if;

    if not exists (
      select 1 from public.doctors d
      where d.id = v_doctor_id
        and d.clinic_id = v_request.clinic_id
        and d.active
    ) then
      raise exception 'Selected doctor is unavailable';
    end if;

    if v_request.service_id is not null and not exists (
      select 1 from public.services s
      where s.id = v_request.service_id
        and s.clinic_id = v_request.clinic_id
        and s.active
    ) then
      raise exception 'Selected service is unavailable';
    end if;

    -- Verify the proposed appointment falls inside the doctor's
    -- configured recurring working hours in the clinic timezone.
    v_local_start := v_request.proposed_start at time zone v_timezone;
    v_local_end := v_request.proposed_end at time zone v_timezone;
    v_weekday := extract(dow from v_local_start)::integer;

    if v_local_start::date <> v_local_end::date then
      raise exception 'Appointment must fit within one working day';
    end if;

    select exists (
      select 1
      from public.doctor_availability da
      where da.clinic_id = v_request.clinic_id
        and da.doctor_id = v_doctor_id
        and da.weekday = v_weekday
        and v_local_start::time >= da.starts_at
        and v_local_end::time <= da.ends_at
    ) into v_schedule_exists;

    if not v_schedule_exists then
      raise exception 'Appointment is outside the doctor working hours';
    end if;
  end if;

  if v_request.request_type = 'new' then

    select id into v_patient_id
    from public.patients
    where clinic_id = v_request.clinic_id
      and phone = v_request.patient_phone
    order by created_at desc
    limit 1;

    if v_patient_id is null then
      insert into public.patients(clinic_id, full_name, phone)
      values (
        v_request.clinic_id,
        v_request.patient_name,
        v_request.patient_phone
      )
      returning id into v_patient_id;
    end if;

    insert into public.appointments(
      clinic_id, patient_id, doctor_id, service_id,
      starts_at, ends_at, status
    )
    values (
      v_request.clinic_id, v_patient_id, v_doctor_id,
      v_request.service_id, v_request.proposed_start,
      v_request.proposed_end, 'confirmed'
    )
    returning id into v_appointment_id;

  elsif v_request.request_type = 'reschedule' then

    update public.appointments
    set doctor_id = v_doctor_id,
        service_id = coalesce(v_request.service_id, service_id),
        starts_at = v_request.proposed_start,
        ends_at = v_request.proposed_end
    where id = v_request.appointment_id
      and clinic_id = v_request.clinic_id
    returning id into v_appointment_id;

  elsif v_request.request_type = 'cancel' then

    update public.appointments
    set status = 'cancelled'
    where id = v_request.appointment_id
      and clinic_id = v_request.clinic_id
      and status = 'confirmed'
    returning id into v_appointment_id;

    if not found then
      raise exception 'Appointment is no longer active';
    end if;

  end if;

  update public.pending_changes
  set status = 'accepted',
      reviewed_at = now(),
      reviewed_by = (select auth.uid())
  where id = p_request_id;

  return v_appointment_id;
end;
$$;

revoke all on function public.review_pending_change(uuid, text)
  from public, anon;

grant execute on function public.review_pending_change(uuid, text)
  to authenticated;


-- ============================================================
-- 26. SERVER-SIDE ACCESS
-- Service role is only for trusted server code.
-- Never expose its key in browser/client code.
-- ============================================================

grant usage on schema public to service_role;

grant all privileges on public.clinics,
  public.profiles,
  public.memberships,
  public.doctors,
  public.services,
  public.doctor_availability,
  public.patients,
  public.appointments,
  public.pending_changes,
  public.call_logs
to service_role;

grant usage on schema private to service_role;

-- Keep the existing registrations table and its data intact.
-- Its existing API continues using service_role.


-- ============================================================
-- 27. COMPLETE MIGRATION
-- ============================================================

commit;
