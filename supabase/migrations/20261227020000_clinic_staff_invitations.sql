-- NIVARA: secure, clinic-scoped staff invitations and role management.

create table public.clinic_invitations (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references public.clinics(id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin', 'doctor', 'receptionist')),
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  invited_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id),
  revoked_at timestamptz,
  check (email = lower(trim(email))),
  check (expires_at > created_at),
  check ((accepted_at is null) = (accepted_by is null)),
  check (accepted_at is null or revoked_at is null)
);

create index clinic_invitations_clinic_created_idx
  on public.clinic_invitations (clinic_id, created_at desc);

create unique index clinic_invitations_one_pending_per_email_idx
  on public.clinic_invitations (clinic_id, email)
  where accepted_at is null and revoked_at is null;

alter table public.clinic_invitations enable row level security;

revoke all on public.clinic_invitations from anon, authenticated;

-- Generate an invitation. Re-generating one for the same email
-- revokes its previous unaccepted invitation in this clinic.
create or replace function public.create_clinic_invitation(
  p_clinic_id uuid,
  p_email text,
  p_role text,
  p_token_hash text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := (select auth.uid());
  v_actor_role text;
  v_email text := lower(trim(p_email));
  v_id uuid;
begin
  if v_actor is null then
    raise exception 'Authentication required';
  end if;

  if v_email is null or v_email = '' or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     or p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$'
     or p_role is null or p_role not in ('admin', 'doctor', 'receptionist') then
    raise exception 'Invalid invitation details';
  end if;

  select role into v_actor_role
  from public.memberships
  where clinic_id = p_clinic_id and user_id = v_actor;

  if v_actor_role is null then
    raise exception 'Not authorized to manage clinic staff';
  end if;

  if p_role = 'admin' and v_actor_role <> 'owner' then
    raise exception 'Only the clinic owner can invite an admin';
  end if;

  if p_role <> 'admin' and v_actor_role not in ('owner', 'admin') then
    raise exception 'Not authorized to manage clinic staff';
  end if;

  if not exists (
    select 1 from auth.users
    where lower(email) = v_email
      and email_confirmed_at is not null
  ) then
    raise exception 'No confirmed NIVARA account exists for this email';
  end if;

  if exists (
    select 1
    from public.memberships m
    join auth.users u on u.id = m.user_id
    where m.clinic_id = p_clinic_id
      and lower(u.email) = v_email
  ) then
    raise exception 'This user is already a member of the clinic';
  end if;

  update public.clinic_invitations
  set revoked_at = now()
  where clinic_id = p_clinic_id
    and email = v_email
    and accepted_at is null
    and revoked_at is null;

  insert into public.clinic_invitations (
    clinic_id, email, role, token_hash, invited_by, expires_at
  )
  values (
    p_clinic_id, v_email, p_role, p_token_hash, v_actor, now() + interval '24 hours'
  )
  returning id into v_id;

  return v_id;
end;
$$;

-- List invitations only to clinic owners and admins.
create or replace function public.list_clinic_invitations(p_clinic_id uuid)
returns table (
  id uuid,
  email text,
  role text,
  created_at timestamptz,
  expires_at timestamptz,
  invited_by uuid,
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not private.has_clinic_role(p_clinic_id, array['owner', 'admin']) then
    raise exception 'Not authorized to manage clinic staff';
  end if;

  return query
  select i.id, i.email, i.role, i.created_at, i.expires_at,
         i.invited_by, i.accepted_at, i.accepted_by, i.revoked_at
  from public.clinic_invitations i
  where i.clinic_id = p_clinic_id
  order by i.created_at desc
  limit 200;
end;
$$;

-- Accept an invitation using the signed-in user's confirmed email.
create or replace function public.accept_clinic_invitation(p_token_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_email text;
  v_invite public.clinic_invitations%rowtype;
  v_membership uuid;
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;

  if p_token_hash is null or p_token_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid or unavailable invitation';
  end if;

  select lower(email) into v_email
  from auth.users
  where id = v_user and email_confirmed_at is not null;

  if v_email is null then
    raise exception 'A confirmed NIVARA account is required';
  end if;

  select * into v_invite
  from public.clinic_invitations
  where token_hash = p_token_hash
  for update;

  if not found
     or v_invite.accepted_at is not null
     or v_invite.revoked_at is not null
     or v_invite.expires_at <= now()
     or v_invite.email <> v_email then
    raise exception 'Invalid, expired, or unavailable invitation';
  end if;

  insert into public.memberships (clinic_id, user_id, role)
  values (v_invite.clinic_id, v_user, v_invite.role)
  returning id into v_membership;

  update public.clinic_invitations
  set accepted_at = now(), accepted_by = v_user
  where id = v_invite.id;

  return v_membership;
end;
$$;

-- Revoke an invitation that has not yet been accepted.
create or replace function public.revoke_clinic_invitation(p_invitation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invite public.clinic_invitations%rowtype;
  v_actor_role text;
begin
  select * into v_invite
  from public.clinic_invitations
  where id = p_invitation_id
  for update;

  if not found then
    raise exception 'Invitation not found';
  end if;

  select role into v_actor_role
  from public.memberships
  where clinic_id = v_invite.clinic_id
    and user_id = (select auth.uid());

  if v_actor_role not in ('owner', 'admin') or v_actor_role is null then
    raise exception 'Not authorized to manage clinic staff';
  end if;

  if v_invite.role = 'admin' and v_actor_role <> 'owner' then
    raise exception 'Only the clinic owner can revoke an admin invitation';
  end if;

  if v_invite.accepted_at is not null or v_invite.revoked_at is not null then
    raise exception 'Invitation is no longer pending';
  end if;

  update public.clinic_invitations
  set revoked_at = now()
  where id = p_invitation_id;
end;
$$;

-- Change a staff role without removing and re-adding the membership.
create or replace function public.change_clinic_member_role(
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
  v_actor uuid := (select auth.uid());
  v_actor_role text;
  v_target_role text;
  v_membership_id uuid;
begin
  if v_actor is null then
    raise exception 'Authentication required';
  end if;

  if p_role is null or p_role not in ('admin', 'doctor', 'receptionist') then
    raise exception 'Invalid staff role';
  end if;

  select role into v_actor_role
  from public.memberships
  where clinic_id = p_clinic_id and user_id = v_actor;

  if v_actor_role not in ('owner', 'admin') or v_actor_role is null then
    raise exception 'Not authorized to manage clinic staff';
  end if;

  select id, role into v_membership_id, v_target_role
  from public.memberships
  where clinic_id = p_clinic_id and user_id = p_user_id
  for update;

  if v_membership_id is null then
    raise exception 'Membership not found';
  end if;

  if v_target_role = 'owner' then
    raise exception 'Owner role cannot be changed here';
  end if;

  if (p_role = 'admin' or v_target_role = 'admin')
     and v_actor_role <> 'owner' then
    raise exception 'Only the clinic owner can manage admin roles';
  end if;

  update public.memberships
  set role = p_role
  where id = v_membership_id;

  return v_membership_id;
end;
$$;

revoke all on function public.create_clinic_invitation(uuid, text, text, text) from public, anon;
revoke all on function public.list_clinic_invitations(uuid) from public, anon;
revoke all on function public.accept_clinic_invitation(text) from public, anon;
revoke all on function public.revoke_clinic_invitation(uuid) from public, anon;
revoke all on function public.change_clinic_member_role(uuid, uuid, text) from public, anon;

grant execute on function public.create_clinic_invitation(uuid, text, text, text) to authenticated;
grant execute on function public.list_clinic_invitations(uuid) to authenticated;
grant execute on function public.accept_clinic_invitation(text) to authenticated;
grant execute on function public.revoke_clinic_invitation(uuid) to authenticated;
grant execute on function public.change_clinic_member_role(uuid, uuid, text) to authenticated;
