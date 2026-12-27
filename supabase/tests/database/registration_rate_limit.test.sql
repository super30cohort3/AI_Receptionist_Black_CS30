
begin;

create extension if not exists pgtap;
select plan(13);

select has_table(
  'private',
  'registration_rate_limits',
  'rate limit table exists'
);

select ok(
  has_function_privilege(
    'service_role',
    'public.consume_registration_rate_limit(text)',
    'EXECUTE'
  ),
  'service role can execute rate limiter'
);

select ok(
  not has_function_privilege(
    'anon',
    'public.consume_registration_rate_limit(text)',
    'EXECUTE'
  ),
  'anonymous role cannot execute rate limiter'
);

select ok(
  not has_function_privilege(
    'authenticated',
    'public.consume_registration_rate_limit(text)',
    'EXECUTE'
  ),
  'authenticated role cannot execute rate limiter'
);

set local role service_role;

select is(
  public.consume_registration_rate_limit(repeat('a', 64)),
  true,
  'first attempt is allowed'
);

select is(
  public.consume_registration_rate_limit(repeat('a', 64)),
  true,
  'second attempt is allowed'
);

select is(
  public.consume_registration_rate_limit(repeat('a', 64)),
  true,
  'third attempt is allowed'
);

select is(
  public.consume_registration_rate_limit(repeat('a', 64)),
  true,
  'fourth attempt is allowed'
);

select is(
  public.consume_registration_rate_limit(repeat('a', 64)),
  true,
  'fifth attempt is allowed'
);

select is(
  public.consume_registration_rate_limit(repeat('a', 64)),
  false,
  'sixth attempt is blocked'
);

select is(
  public.consume_registration_rate_limit(repeat('b', 64)),
  true,
  'different IP hash has a separate limit'
);

select throws_ok(
  $$ select public.consume_registration_rate_limit('invalid') $$,
  'P0001',
  'Invalid registration rate limit key',
  'invalid hash is rejected'
);

reset role;

set local role anon;

select throws_ok(
  $$ select public.consume_registration_rate_limit(repeat('c', 64)) $$,
  '42501',
  null,
  'anonymous execution is denied'
);

reset role;

select * from finish();
rollback;
