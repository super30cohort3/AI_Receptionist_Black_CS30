-- Read-only: one SELECT over system catalogs. Returns structure only, no table rows.
select jsonb_pretty(jsonb_build_object(
  'postgres_version', current_setting('server_version'),
  'migration_history_exists', to_regclass('supabase_migrations.schema_migrations') is not null,
  'tables', (select jsonb_agg(jsonb_build_object(
      'name', n.nspname || '.' || c.relname, 'rls', c.relrowsecurity, 'grants', c.relacl::text)
      order by n.nspname, c.relname)
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r','p','v','m') and n.nspname in ('public','nixi','audit','private')),
  'registrations_columns', (select jsonb_agg(jsonb_build_object(
      'name', column_name, 'type', data_type, 'nullable', is_nullable, 'default', column_default)
      order by ordinal_position)
    from information_schema.columns where table_schema = 'public' and table_name = 'registrations'),
  'registrations_constraints', (select jsonb_agg(pg_get_constraintdef(oid))
    from pg_constraint where conrelid = to_regclass('public.registrations')),
  'registrations_indexes', (select jsonb_agg(indexdef)
    from pg_indexes where schemaname = 'public' and tablename = 'registrations'),
  'registrations_triggers', (select jsonb_agg(tgname)
    from pg_trigger where tgrelid = to_regclass('public.registrations') and not tgisinternal),
  'policies', (select jsonb_agg(to_jsonb(p)) from pg_policies p
    where schemaname in ('public','nixi','audit','private')),
  'public_functions', (select jsonb_agg(jsonb_build_object(
      'name', p.proname, 'security_definer', p.prosecdef, 'grants', p.proacl::text))
    from pg_proc p where p.pronamespace = 'public'::regnamespace
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')),
  'extensions', (select jsonb_agg(extname order by extname) from pg_extension),
  'available_for_next_steps', (select jsonb_agg(name order by name)
    from pg_available_extensions where name in ('btree_gist','pg_cron','pgtap'))
)) as report;
