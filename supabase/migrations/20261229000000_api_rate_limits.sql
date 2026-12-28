-- ============================================================
-- NIVARA: distributed API rate limits.
-- Only the server (service_role) can call the function. The table lives in
-- the private schema and holds HMAC hashes only, never raw IPs or tokens.
-- Apply this migration BEFORE deploying code that calls consume_rate_limit.
-- ============================================================
begin;
set local lock_timeout = '5s';

create table if not exists private.api_rate_limits (
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  action text not null check (action ~ '^[a-z0-9:_-]{1,64}$'),
  window_start timestamptz not null,
  attempts integer not null default 0 check (attempts >= 0),
  primary key (key_hash, action, window_start)
);

revoke all on table private.api_rate_limits
  from public, anon, authenticated, service_role;

create or replace function public.consume_rate_limit(
  p_key_hash text,
  p_action text,
  p_limit integer,
  p_window_seconds integer default 60
) returns boolean
language plpgsql
security definer
set search_path = pg_catalog, private
as $$
declare
  v_window timestamptz;
  v_attempts integer;
begin
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid rate limit key';
  end if;
  if p_action is null or p_action !~ '^[a-z0-9:_-]{1,64}$' then
    raise exception 'Invalid rate limit action';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 10000 then
    raise exception 'Invalid rate limit';
  end if;
  if p_window_seconds is null or p_window_seconds < 1 or p_window_seconds > 86400 then
    raise exception 'Invalid rate limit window';
  end if;

  v_window := to_timestamp(
    (floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds)::double precision
  );

  delete from private.api_rate_limits
  where window_start < now() - interval '48 hours';

  insert into private.api_rate_limits (key_hash, action, window_start, attempts)
  values (p_key_hash, p_action, v_window, 1)
  on conflict (key_hash, action, window_start)
  do update set attempts = private.api_rate_limits.attempts + 1
  returning attempts into v_attempts;

  return v_attempts <= p_limit;
end;
$$;

revoke all on function public.consume_rate_limit(text, text, integer, integer)
  from public, anon, authenticated;

grant execute on function public.consume_rate_limit(text, text, integer, integer)
  to service_role;

commit;
