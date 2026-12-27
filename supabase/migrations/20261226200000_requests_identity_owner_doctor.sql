-- ============================================================
-- NIVARA: server-only request creation, patient identity checks,
-- practising owners, and review fixes.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- A. An owner may also be a doctor ----------------------------
-- The membership stays 'owner'; a linked doctors row adds the clinical side.
create or replace function private.check_doctor_link() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.user_id is not null then
    perform 1 from public.memberships
    where clinic_id = new.clinic_id and user_id = new.user_id
      and role in ('doctor','owner')
    for share;
    if not found then
      raise exception 'Doctor login must belong to a doctor member or the owner of this clinic';
    end if;
  end if;
  return new;
end $$;

create or replace function private.unlink_doctor() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or new.role not in ('doctor','owner') then
    update public.doctors set user_id = null, active = false
    where clinic_id = old.clinic_id and user_id = old.user_id;
  end if;
  return null;
end $$;

create or replace function private.is_assigned_doctor(p_clinic_id uuid, p_doctor_id uuid)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.doctors d
    join public.memberships m on m.clinic_id = d.clinic_id and m.user_id = d.user_id
    where d.clinic_id = p_clinic_id and d.id = p_doctor_id
      and d.user_id = (select auth.uid()) and d.active
      and m.role in ('doctor','owner'));
$$;

-- B. Who created a request, and how the patient was checked ----
alter table public.pending_changes
  add column created_by uuid references auth.users(id),
  add column identity_method text check (identity_method in ('otp','in_person')),
  add constraint pending_changes_identity
    check (request_type = 'new' or identity_method is not null);

-- A changed number cannot receive verification codes for 24 hours.
alter table public.patients add column phone_changed_at timestamptz;
create function private.stamp_phone_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.phone is distinct from old.phone then new.phone_changed_at := now(); end if;
  return new;
end $$;
create trigger patients_phone_change before update of phone on public.patients
  for each row execute function private.stamp_phone_change();

-- C. One-time codes. Only HMAC hashes are stored; the server holds the key.
create table public.identity_challenges (
  id uuid primary key,
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  action text not null check (action in ('reschedule','cancel')),
  code_hash text not null check (length(code_hash) >= 32),
  attempts smallint not null default 0,
  expires_at timestamptz not null default now() + interval '5 minutes',
  verified_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index identity_challenges_recent_idx
  on public.identity_challenges(appointment_id, created_at);
alter table public.identity_challenges enable row level security;
revoke all on public.identity_challenges from public, anon, authenticated, service_role;

-- Returns the number ON FILE to send the code to, or null. The server must
-- give the caller the same reply either way.
create function public.start_identity_check(
  p_challenge_id uuid, p_code_hash text, p_clinic_id uuid,
  p_patient_name text, p_patient_phone text, p_date date, p_action text
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  v_appointment_id uuid;
  v_phone text;
begin
  select a.id, p.phone into v_appointment_id, v_phone
  from public.appointments a
  join public.patients p on p.id = a.patient_id
  join public.clinics c on c.id = a.clinic_id
  where a.clinic_id = p_clinic_id and a.status = 'confirmed' and a.starts_at > now()
    and (a.starts_at at time zone c.timezone)::date = p_date
    and lower(trim(p.full_name)) = lower(trim(p_patient_name))
    and right(regexp_replace(p.phone, '\D', '', 'g'), 10)
      = right(regexp_replace(p_patient_phone, '\D', '', 'g'), 10)
    and (p.phone_changed_at is null or p.phone_changed_at < now() - interval '24 hours')
  order by a.starts_at limit 1;
  if not found then return null; end if;

  -- At most three codes an hour for one appointment.
  perform pg_advisory_xact_lock(hashtextextended(v_appointment_id::text, 2));
  if (select count(*) from public.identity_challenges
      where appointment_id = v_appointment_id
        and created_at > now() - interval '1 hour') >= 3 then
    return null;
  end if;

  insert into public.identity_challenges(id, clinic_id, appointment_id, action, code_hash)
  values (p_challenge_id, p_clinic_id, v_appointment_id, p_action, p_code_hash);
  return v_phone;
end $$;

-- Never raises on a wrong code, so the attempt count is always saved.
create function public.confirm_identity_check(p_challenge_id uuid, p_code_hash text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v public.identity_challenges%rowtype;
begin
  select * into v from public.identity_challenges where id = p_challenge_id for update;
  if not found or v.verified_at is not null or v.expires_at <= now() or v.attempts >= 5 then
    return false;
  end if;
  if v.code_hash is distinct from p_code_hash then
    update public.identity_challenges set attempts = attempts + 1 where id = v.id;
    return false;
  end if;
  update public.identity_challenges
  set verified_at = now(), expires_at = now() + interval '10 minutes'
  where id = v.id;
  return true;
end $$;

-- D. Request creation is server-only ---------------------------
-- The earlier function becomes an internal core behind three entry points.
alter function public.create_change_request(uuid, text, text, text, uuid, uuid, uuid, timestamptz)
  set schema private;

-- Nixi: new bookings only.
create function public.create_new_request(
  p_clinic_id uuid, p_patient_name text, p_patient_phone text,
  p_doctor_id uuid, p_proposed_start timestamptz, p_service_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
begin
  -- Stop one number from holding many slots.
  perform pg_advisory_xact_lock(hashtextextended(p_clinic_id::text || p_patient_phone, 3));
  if (select count(*) from public.pending_changes
      where clinic_id = p_clinic_id and patient_phone = p_patient_phone
        and status = 'pending' and expires_at > now()) >= 3 then
    raise exception 'Too many open requests for this number';
  end if;
  return private.create_change_request(p_clinic_id, 'new', p_patient_name,
    p_patient_phone, null, p_doctor_id, p_service_id, p_proposed_start);
end $$;

-- Locks and spends a verified challenge; any later error rolls this back.
create function private.use_challenge(p_challenge_id uuid)
returns public.identity_challenges
language plpgsql security definer set search_path = '' as $$
declare
  v public.identity_challenges%rowtype;
begin
  select * into v from public.identity_challenges where id = p_challenge_id for update;
  if not found or v.verified_at is null or v.consumed_at is not null or v.expires_at <= now() then
    raise exception 'Identity verification is required';
  end if;
  update public.identity_challenges set consumed_at = now() where id = v.id;
  return v;
end $$;

-- The core inserts without identity_method, so set it from a transaction setting.
create function private.stamp_request() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.identity_method := coalesce(new.identity_method,
    nullif(current_setting('nivara.identity_method', true), ''));
  return new;
end $$;
create trigger pending_changes_stamp before insert on public.pending_changes
  for each row execute function private.stamp_request();

-- Nixi: reschedule or cancel exactly the verified appointment and action.
create function public.create_verified_change_request(
  p_challenge_id uuid, p_proposed_start timestamptz default null, p_doctor_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v public.identity_challenges%rowtype := private.use_challenge(p_challenge_id);
  v_name text;
  v_phone text;
  v_id uuid;
begin
  select p.full_name, p.phone into v_name, v_phone
  from public.appointments a join public.patients p on p.id = a.patient_id
  where a.id = v.appointment_id;
  perform set_config('nivara.identity_method', 'otp', true);
  v_id := private.create_change_request(v.clinic_id, v.action, v_name, v_phone,
    v.appointment_id, p_doctor_id, null, p_proposed_start);
  perform set_config('nivara.identity_method', '', true);
  return v_id;
end $$;

-- Staff (through the API, which has already verified the login token).
create function public.create_staff_change_request(
  p_actor_id uuid, p_clinic_id uuid, p_request_type text,
  p_patient_name text default null, p_patient_phone text default null,
  p_appointment_id uuid default null, p_doctor_id uuid default null,
  p_service_id uuid default null, p_proposed_start timestamptz default null,
  p_identity_method text default null, p_challenge_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v public.identity_challenges%rowtype;
  v_name text := p_patient_name;
  v_phone text := p_patient_phone;
  v_method text;
  v_id uuid;
begin
  perform 1 from public.memberships
  where clinic_id = p_clinic_id and user_id = p_actor_id
    and role in ('owner','admin','receptionist')
  for share;
  if not found then raise exception 'Not authorized to create requests'; end if;

  if p_request_type in ('reschedule','cancel') then
    if p_identity_method = 'otp' then
      v := private.use_challenge(p_challenge_id);
      if v.clinic_id <> p_clinic_id or v.action <> p_request_type
         or v.appointment_id is distinct from p_appointment_id then
        raise exception 'Identity verification does not match this request';
      end if;
    elsif p_identity_method is distinct from 'in_person' then
      raise exception 'Identity verification is required';
    end if;
    v_method := p_identity_method;
    select p.full_name, p.phone into v_name, v_phone
    from public.appointments a join public.patients p on p.id = a.patient_id
    where a.id = p_appointment_id and a.clinic_id = p_clinic_id;
    if not found then raise exception 'No upcoming appointment matches these details'; end if;
  end if;

  perform set_config('nivara.identity_method', coalesce(v_method, ''), true);
  v_id := private.create_change_request(p_clinic_id, p_request_type, v_name, v_phone,
    p_appointment_id, p_doctor_id, p_service_id, p_proposed_start);
  perform set_config('nivara.identity_method', '', true);
  update public.pending_changes set created_by = p_actor_id where id = v_id;
  return v_id;
end $$;

-- E. Grants ----------------------------------------------------
revoke all on sequence public.decision_audit_id_seq from public, anon, authenticated, service_role;

revoke all on function
  private.create_change_request(uuid, text, text, text, uuid, uuid, uuid, timestamptz),
  private.use_challenge(uuid), private.stamp_request(), private.stamp_phone_change()
  from public, anon, authenticated, service_role;

revoke all on function
  public.start_identity_check(uuid, text, uuid, text, text, date, text),
  public.confirm_identity_check(uuid, text),
  public.create_new_request(uuid, text, text, uuid, timestamptz, uuid),
  public.create_verified_change_request(uuid, timestamptz, uuid),
  public.create_staff_change_request(uuid, uuid, text, text, text, uuid, uuid, uuid, timestamptz, text, uuid)
  from public, anon, authenticated;
grant execute on function
  public.start_identity_check(uuid, text, uuid, text, text, date, text),
  public.confirm_identity_check(uuid, text),
  public.create_new_request(uuid, text, text, uuid, timestamptz, uuid),
  public.create_verified_change_request(uuid, timestamptz, uuid),
  public.create_staff_change_request(uuid, uuid, text, text, text, uuid, uuid, uuid, timestamptz, text, uuid)
  to service_role;

commit;
