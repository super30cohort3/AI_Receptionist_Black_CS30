-- ============================================================
-- NIVARA: wider audit trail, reviewer re-check, scheduled expiry.
-- ============================================================
begin;
set local lock_timeout = '5s';

-- A decision only counts if the reviewer is still staff when it is saved.
create function private.check_reviewer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.memberships
  where clinic_id = new.clinic_id and user_id = new.reviewed_by
    and role in ('owner','admin','doctor')
  for share;
  if not found then
    raise exception 'Only the assigned doctor or clinic management can review this request';
  end if;
  return new;
end $$;
create trigger pending_changes_check_reviewer
  before update of status on public.pending_changes
  for each row when (new.status in ('accepted','rejected'))
  execute function private.check_reviewer();

-- Append-only record of access and identity events. No names or numbers.
-- clinic_id has no foreign key, so the trail survives its source rows.
create table public.security_audit (
  id bigint generated always as identity primary key,
  clinic_id uuid not null,
  actor_id uuid,
  action text not null,
  subject_id uuid,
  detail text,
  created_at timestamptz not null default now()
);
alter table public.security_audit enable row level security;
create policy security_audit_read_admin on public.security_audit for select to authenticated
using (private.has_clinic_role(clinic_id, array['owner','admin']));
revoke all on public.security_audit from public, anon, authenticated, service_role;
revoke all on sequence public.security_audit_id_seq from public, anon, authenticated, service_role;
grant select on public.security_audit to authenticated, service_role;

create function private.audit_membership() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  m public.memberships%rowtype;
begin
  if tg_op = 'DELETE' then m := old; else m := new; end if;
  insert into public.security_audit(clinic_id, actor_id, action, subject_id, detail)
  values (m.clinic_id, (select auth.uid()), 'member_' || lower(tg_op), m.user_id, m.role);
  return null;
end $$;
create trigger memberships_audit after insert or update or delete on public.memberships
  for each row execute function private.audit_membership();

create function private.audit_phone_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.security_audit(clinic_id, actor_id, action, subject_id)
  values (new.clinic_id, (select auth.uid()), 'patient_phone_changed', new.id);
  return null;
end $$;
create trigger patients_phone_audit after update of phone on public.patients
  for each row when (old.phone is distinct from new.phone)
  execute function private.audit_phone_change();

create function private.audit_verification() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.security_audit(clinic_id, action, subject_id, detail)
  values (new.clinic_id, 'identity_verified', new.appointment_id, new.action);
  return null;
end $$;
create trigger identity_verified_audit after update of verified_at on public.identity_challenges
  for each row when (old.verified_at is null and new.verified_at is not null)
  execute function private.audit_verification();

revoke all on function private.check_reviewer(), private.audit_membership(),
  private.audit_phone_change(), private.audit_verification()
  from public, anon, authenticated, service_role;

commit;

-- Mark expired requests every five minutes. Expired requests already cannot be
-- approved or hold a slot, so a project without pg_cron still behaves safely.
do $$
begin
  if not exists (select 1 from pg_catalog.pg_available_extensions where name = 'pg_cron') then
    raise notice 'pg_cron is not available: expiry job not scheduled';
    return;
  end if;
  create extension if not exists pg_cron;
  perform cron.schedule('nivara-expire-pending', '*/5 * * * *',
    'select public.expire_pending_changes()');
exception when others then
  raise notice 'Expiry job not scheduled: %', sqlerrm;
end $$;
