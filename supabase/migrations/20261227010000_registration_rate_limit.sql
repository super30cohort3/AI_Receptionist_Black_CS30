begin;

create table if not exists private.registration_rate_limits (
  ip_hash text not null,
  window_start timestamptz not null,
  attempts integer not null default 0,
  primary key (ip_hash, window_start),
  constraint registration_rate_limits_hash_check
    check (ip_hash ~ '^[0-9a-f]{64}$'),
  constraint registration_rate_limits_attempts_check
    check (attempts > 0)
);

revoke all on table private.registration_rate_limits
from public, anon, authenticated, service_role;

create or replace function public.consume_registration_rate_limit(
  p_ip_hash text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
declare
  v_attempts integer;
  v_window timestamptz := date_trunc('hour', now());
begin
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid registration rate limit key';
  end if;

  delete from private.registration_rate_limits
  where window_start < now() - interval '48 hours';

  insert into private.registration_rate_limits (
    ip_hash, window_start, attempts
  )
  values (p_ip_hash, v_window, 1)
  on conflict (ip_hash, window_start)
  do update set attempts =
    private.registration_rate_limits.attempts + 1
  returning attempts into v_attempts;

  return v_attempts <= 5;
end;
$$;

revoke all on function public.consume_registration_rate_limit(text)
from public, anon, authenticated;

grant execute on function public.consume_registration_rate_limit(text)
to service_role;

commit;
