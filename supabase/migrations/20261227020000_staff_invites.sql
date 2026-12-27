-- ============================================================
-- NIVARA: staff join a clinic with a one-time code.
-- An owner or admin creates the code and shares it privately.
-- ============================================================
begin;
set local lock_timeout = '5s';

create table public.staff_invites (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  role text not null check (role in ('admin','doctor','receptionist')),
  doctor_id uuid,
  code_hash text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz,
  foreign key (doctor_id, clinic_id)
    references public.doctors(id, clinic_id) on delete cascade
);
alter table public.staff_invites enable row level security;
-- Reached only through the functions below.
revoke all on public.staff_invites from public, anon, authenticated, service_role;

-- Codes are random, so a plain hash is enough. The code itself is never stored.
create function private.invite_hash(p_code text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(
    upper(regexp_replace(coalesce(p_code, ''), '[^0-9A-Za-z]', '', 'g')), 'UTF8')), 'hex');
$$;

-- p_doctor_id links the login to a doctor already listed in the clinic.
-- Leave it empty and a new doctor is added when the code is used.
create function public.create_staff_invite(
  p_clinic_id uuid, p_role text, p_doctor_id uuid default null
) returns text
language plpgsql security definer set search_path = '' as $$
declare
  -- The first 12 characters of a version 4 UUID are all random.
  v_code text := upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
begin
  if (select auth.uid()) is null then raise exception 'Authentication required'; end if;
  if p_role is null or p_role not in ('admin','doctor','receptionist') then
    raise exception 'Invalid staff role';
  end if;
  if p_role = 'admin' and not private.has_clinic_role(p_clinic_id, array['owner']) then
    raise exception 'Only the clinic owner can invite an admin';
  end if;
  if not private.has_clinic_role(p_clinic_id, array['owner','admin']) then
    raise exception 'Only the clinic owner or an admin can invite staff';
  end if;
  if p_doctor_id is not null and (p_role <> 'doctor' or not exists (
    select 1 from public.doctors
    where id = p_doctor_id and clinic_id = p_clinic_id and user_id is null)) then
    raise exception 'That doctor cannot be linked to a new login';
  end if;

  insert into public.staff_invites(clinic_id, role, doctor_id, code_hash, created_by)
  values (p_clinic_id, p_role, p_doctor_id, private.invite_hash(v_code), (select auth.uid()));
  return substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4) || '-' || substr(v_code, 9, 4);
end $$;

create function public.accept_staff_invite(p_code text, p_full_name text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
  v_name text := left(trim(coalesce(p_full_name, '')), 200);
  v public.staff_invites%rowtype;
begin
  if v_user is null then raise exception 'Authentication required'; end if;
  if v_name = '' then raise exception 'Your name is required'; end if;

  select * into v from public.staff_invites
  where code_hash = private.invite_hash(p_code) for update;
  if not found or v.used_at is not null or v.expires_at <= now() then
    raise exception 'This code is wrong, already used or expired';
  end if;
  -- A code stops working if its creator could no longer invite this role.
  if not exists (
    select 1 from public.memberships
    where clinic_id = v.clinic_id and user_id = v.created_by
      and (role = 'owner' or (role = 'admin' and v.role <> 'admin'))) then
    raise exception 'This code is wrong, already used or expired';
  end if;
  if exists (select 1 from public.memberships
             where clinic_id = v.clinic_id and user_id = v_user) then
    raise exception 'You already belong to this clinic';
  end if;

  insert into public.profiles(id, full_name) values (v_user, v_name)
  on conflict (id) do nothing;
  insert into public.memberships(clinic_id, user_id, role)
  values (v.clinic_id, v_user, v.role);

  if v.role = 'doctor' then
    if v.doctor_id is null then
      insert into public.doctors(clinic_id, user_id, name) values (v.clinic_id, v_user, v_name);
    else
      update public.doctors set user_id = v_user, active = true
      where id = v.doctor_id and clinic_id = v.clinic_id and user_id is null;
      if not found then raise exception 'That doctor already has a login'; end if;
    end if;
  end if;

  update public.staff_invites set used_at = now() where id = v.id;
  return v.clinic_id;
end $$;

-- Names for the team page and the change history. Owners and admins only.
create function public.list_clinic_staff(p_clinic_id uuid)
returns table (user_id uuid, full_name text, role text)
language sql stable security definer set search_path = '' as $$
  select m.user_id, coalesce(p.full_name, 'Staff member'), m.role
  from public.memberships m
  left join public.profiles p on p.id = m.user_id
  where m.clinic_id = p_clinic_id
    and private.has_clinic_role(p_clinic_id, array['owner','admin'])
  order by m.created_at;
$$;

revoke all on function private.invite_hash(text)
  from public, anon, authenticated, service_role;
revoke all on function
  public.create_staff_invite(uuid, text, uuid),
  public.accept_staff_invite(text, text),
  public.list_clinic_staff(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  public.create_staff_invite(uuid, text, uuid),
  public.accept_staff_invite(text, text),
  public.list_clinic_staff(uuid)
  to authenticated;

commit;
