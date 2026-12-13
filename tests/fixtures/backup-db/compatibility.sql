SELECT jsonb_build_object(
  'pg17', current_setting('server_version_num')::int / 10000 = 17,
  'availableExtensions', (SELECT count(*) FROM pg_available_extensions
    WHERE name IN ('pg_stat_statements','pgcrypto','supabase_vault','uuid-ossp')),
  'installedExtensions', (SELECT count(*) FROM pg_extension
    WHERE extname IN ('pg_stat_statements','pgcrypto','supabase_vault','uuid-ossp')),
  'vaultInstalled', EXISTS (SELECT FROM pg_extension WHERE extname='supabase_vault'),
  'vaultObjects', to_regclass('vault.secrets') IS NOT NULL AND to_regclass('vault.decrypted_secrets') IS NOT NULL,
  'roles', (SELECT count(*) FROM pg_roles WHERE rolname IN
    ('anon','authenticated','service_role','supabase_admin','supabase_auth_admin','supabase_storage_admin')),
  'auth', to_regclass('auth.users') IS NOT NULL,
  'storage', to_regclass('storage.objects') IS NOT NULL,
  'ledger', to_regclass('supabase_migrations.schema_migrations') IS NOT NULL
);
