-- Autenticación propia de la app (sustituye a Supabase Auth).
-- auth.users ya existe (lo crea scripts/migrate.ts antes de las migraciones).

alter table auth.users add column if not exists password_hash text;
alter table auth.users add column if not exists totp_secret_enc text;        -- cifrado con ENCRYPTION_KEY
alter table auth.users add column if not exists totp_enabled_at timestamptz;
alter table auth.users add column if not exists totp_last_step bigint;           -- evita reutilizar un código
alter table auth.users add column if not exists failed_logins int not null default 0;
alter table auth.users add column if not exists locked_until timestamptz;
alter table auth.users add column if not exists created_at timestamptz not null default now();
alter table auth.users add column if not exists last_sign_in_at timestamptz;

create unique index if not exists users_email_lower on auth.users (lower(email));

-- Sesiones: en la cookie va un token aleatorio; aquí sólo su SHA-256.
create table if not exists auth.sessions (
  id text primary key,                         -- sha256(token)
  user_id uuid not null references auth.users(id) on delete cascade,
  aal text not null default 'aal1' check (aal in ('aal1', 'aal2')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ip text,
  user_agent text
);
create index if not exists sessions_user on auth.sessions (user_id);
create index if not exists sessions_expires on auth.sessions (expires_at);

-- Intentos de acceso por IP (limita ataques de fuerza bruta repartidos entre cuentas).
create table if not exists auth.login_attempts (
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_ip_at on auth.login_attempts (ip, at);

-- Nadie salvo el backend (propietario de la BD) accede a estas tablas.
revoke all on auth.users, auth.sessions, auth.login_attempts from anon, authenticated;
