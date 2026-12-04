-- Funcionamiento sin Redis (sólo Vercel + Postgres):
-- cerrojos por conversación y contadores de límite de peticiones.
create table if not exists public.app_locks (
  key text primary key,
  token uuid not null,
  expires_at timestamptz not null
);

create table if not exists public.rate_counters (
  key text primary key,
  n integer not null,
  expires_at timestamptz not null
);
create index if not exists rate_counters_expires_idx on public.rate_counters (expires_at);

-- Tablas internas: sólo el servidor (rol propietario) accede.
alter table public.app_locks enable row level security;
alter table public.rate_counters enable row level security;
revoke all on public.app_locks, public.rate_counters from anon, authenticated;
