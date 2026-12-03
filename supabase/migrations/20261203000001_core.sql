-- =====================================================================
-- MuebleBot · Esquema principal (multiempresa)
-- Todas las tablas de negocio llevan org_id y Row Level Security.
-- El backend (worker y rutas de servidor) accede con un rol de servicio
-- y SIEMPRE filtra por org_id; RLS es la segunda línea de defensa y la
-- que protege las suscripciones Realtime del navegador.
-- =====================================================================

create extension if not exists pgcrypto;
create extension if not exists pg_trgm;
create extension if not exists unaccent;
create extension if not exists vector;

-- unaccent() no es IMMUTABLE; envoltorio inmutable para índices/columnas generadas
create or replace function public.f_unaccent(text) returns text
  language sql immutable parallel safe strict
  as $$ select public.unaccent('public.unaccent'::regdictionary, $1) $$;

create or replace function public.f_arr(text[]) returns text
  language sql immutable parallel safe
  as $$ select coalesce(array_to_string($1, ' '), '') $$;

create or replace function public.touch_updated_at() returns trigger
  language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ---------------------------------------------------------------------
-- Plataforma / SaaS
-- ---------------------------------------------------------------------
create table public.plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  price_monthly_cents integer not null default 0,
  currency text not null default 'EUR',
  stripe_price_id text,
  limits jsonb not null default '{}'::jsonb, -- {max_users, max_products, max_ai_cost_cents, max_conversations_month}
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  status text not null default 'active' check (status in ('active','suspended','cancelled')),
  plan_id uuid references public.plans(id),
  timezone text not null default 'Europe/Madrid',
  currency text not null default 'EUR',
  locale text not null default 'es',
  country text not null default 'ES',
  legal_name text,
  tax_id text,
  address text,
  require_2fa boolean not null default false,
  retention_days integer not null default 730 check (retention_days >= 30),
  ai_monthly_budget_cents integer not null default 10000,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_org_touch before update on public.organizations for each row execute function public.touch_updated_at();

create table public.subscriptions (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  plan_id uuid references public.plans(id),
  status text not null default 'trialing' check (status in ('trialing','active','past_due','cancelled','internal')),
  stripe_customer_id text,
  stripe_subscription_id text unique,
  current_period_end timestamptz,
  updated_at timestamptz not null default now()
);

create table public.platform_admins (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);

create table public.profiles (
  user_id uuid primary key,
  email text not null,
  full_name text,
  avatar_url text,
  created_at timestamptz not null default now()
);

create table public.memberships (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null,
  role text not null check (role in ('owner','admin','manager','agent','viewer')),
  active boolean not null default true,
  notify_handoffs boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create index on public.memberships(user_id);

create table public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin','manager','agent','viewer')),
  token_hash text not null unique,
  invited_by uuid,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  created_at timestamptz not null default now()
);

-- contadores para numeración de presupuestos / pedidos / facturas
create table public.org_counters (
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  value bigint not null default 0,
  primary key (org_id, kind)
);

create or replace function public.next_counter(p_org uuid, p_kind text) returns bigint
  language plpgsql as $$
declare v bigint;
begin
  insert into public.org_counters(org_id, kind, value) values (p_org, p_kind, 1)
  on conflict (org_id, kind) do update set value = public.org_counters.value + 1
  returning value into v;
  return v;
end $$;

-- ---------------------------------------------------------------------
-- Integraciones / credenciales (cifradas en aplicación con AES-256-GCM)
-- ---------------------------------------------------------------------
create table public.whatsapp_accounts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  waba_id text not null,
  phone_number_id text not null unique,
  display_phone text,
  verified_name text,
  access_token_enc text not null,
  coexistence boolean not null default false,
  status text not null default 'pending' check (status in ('pending','connected','offboarded','disconnected','error')),
  quality_rating text,
  messaging_limit text,
  last_error text,
  connected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.whatsapp_accounts(org_id);
create trigger trg_wa_touch before update on public.whatsapp_accounts for each row execute function public.touch_updated_at();

create table public.integration_credentials (
  org_id uuid not null references public.organizations(id) on delete cascade,
  provider text not null check (provider in ('anthropic','openai','stripe','catalog_api')),
  data_enc text not null,
  hint text, -- últimos 4 caracteres, para mostrar
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (org_id, provider)
);

create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  prefix text not null,
  key_hash text not null unique,
  scopes text[] not null default array['catalog:write','catalog:read'],
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Configuración de IA y negociación
-- ---------------------------------------------------------------------
create table public.ai_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  assistant_name text not null default 'Asistente',
  personality text not null default 'Cercano, resolutivo y experto en descanso y mobiliario. Nunca agobia al cliente.',
  tone text not null default 'cercano' check (tone in ('formal','cercano','muy_cercano')),
  languages text[] not null default array['es'],
  custom_instructions text not null default '',
  sales_goals text not null default '',
  business_hours jsonb not null default '{"mon":[["09:30","14:00"],["17:00","20:30"]],"tue":[["09:30","14:00"],["17:00","20:30"]],"wed":[["09:30","14:00"],["17:00","20:30"]],"thu":[["09:30","14:00"],["17:00","20:30"]],"fri":[["09:30","14:00"],["17:00","20:30"]],"sat":[["10:00","14:00"]],"sun":[]}'::jsonb,
  ai_outside_hours_only boolean not null default false,
  after_hours_note text not null default '',
  return_policy text not null default '',
  shipping_policy text not null default '',
  payment_methods text not null default '',
  autonomy text not null default 'standard' check (autonomy in ('conservative','standard','high')),
  default_mode text not null default 'auto' check (default_mode in ('auto','copilot','manual')),
  provider text not null default 'anthropic' check (provider in ('anthropic','openai')),
  model text not null default 'claude-opus-5-5',
  effort text not null default 'low' check (effort in ('low','medium','high')),
  aggregation_window_seconds integer not null default 8 check (aggregation_window_seconds between 2 and 60),
  max_reply_chars integer not null default 600,
  allow_payment_links boolean not null default true,
  require_seller_confirmation boolean not null default false,
  handoff_rules jsonb not null default '{"on_human_request":true,"on_complaint":true,"on_return":true,"on_missing_info":true,"on_discount_exceeded":true,"on_payment_issue":true,"on_angry":true,"order_total_above_cents":null}'::jsonb,
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.negotiation_settings (
  org_id uuid primary key references public.organizations(id) on delete cascade,
  enabled boolean not null default true,
  global_max_discount_pct numeric(5,2) not null default 5 check (global_max_discount_pct between 0 and 90),
  -- [{"min_qty":2,"discount_pct":5}]
  quantity_tiers jsonb not null default '[]'::jsonb,
  -- [{"name":"Canapé + colchón","category_slugs":["canapes","colchones"],"discount_pct":8}]
  bundle_rules jsonb not null default '[]'::jsonb,
  -- {"free_above_cents":80000,"max_shipping_discount_pct":50}
  shipping_discount jsonb not null default '{}'::jsonb,
  special_conditions text not null default '',
  -- cuántas concesiones como máximo por conversación (escalonado)
  max_concessions integer not null default 2,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Catálogo
-- ---------------------------------------------------------------------
create table public.categories (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  slug text not null,
  parent_id uuid references public.categories(id) on delete set null,
  synonyms text[] not null default '{}',
  sort integer not null default 0,
  created_at timestamptz not null default now(),
  unique (org_id, slug)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  name text not null,
  reference text not null,
  description text not null default '',
  price_cents integer not null check (price_cents >= 0),
  sale_price_cents integer check (sale_price_cents is null or sale_price_cents >= 0),
  sale_ends_at timestamptz,
  stock integer not null default 0,
  allow_backorder boolean not null default false,
  colors text[] not null default '{}',
  materials text[] not null default '{}',
  width_cm numeric(7,1),
  length_cm numeric(7,1),
  height_cm numeric(7,1),
  dimensions_text text,
  delivery_days_min integer,
  delivery_days_max integer,
  shipping_cost_cents integer, -- null = según zona
  assembly_available boolean not null default false,
  assembly_cost_cents integer,
  warranty_months integer,
  tags text[] not null default '{}',
  active boolean not null default true,
  external_source text,
  external_id text,
  search_tsv tsvector generated always as (
    setweight(to_tsvector('spanish', public.f_unaccent(coalesce(name,''))), 'A') ||
    setweight(to_tsvector('spanish', public.f_unaccent(coalesce(reference,''))), 'A') ||
    setweight(to_tsvector('spanish', public.f_unaccent(public.f_arr(tags) || ' ' || public.f_arr(colors) || ' ' || public.f_arr(materials))), 'B') ||
    setweight(to_tsvector('spanish', public.f_unaccent(coalesce(description,''))), 'C')
  ) stored,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, reference)
);
create index on public.products(org_id, category_id) where deleted_at is null;
create index products_tsv_idx on public.products using gin(search_tsv);
create index products_name_trgm on public.products using gin (public.f_unaccent(lower(name)) gin_trgm_ops);
create unique index products_external_idx on public.products(org_id, external_source, external_id) where external_id is not null;
create trigger trg_products_touch before update on public.products for each row execute function public.touch_updated_at();

-- Información comercial PRIVADA: nunca se envía a la IA ni a roles sin permiso
create table public.product_private (
  product_id uuid primary key references public.products(id) on delete cascade,
  org_id uuid not null references public.organizations(id) on delete cascade,
  cost_cents integer,
  min_price_cents integer, -- precio mínimo autorizado
  max_discount_pct numeric(5,2), -- si null se usa el global
  updated_at timestamptz not null default now()
);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  name text not null,
  sku text,
  color text,
  width_cm numeric(7,1),
  length_cm numeric(7,1),
  height_cm numeric(7,1),
  price_cents integer,
  sale_price_cents integer,
  stock integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.product_variants(product_id);

create table public.product_media (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  variant_id uuid references public.product_variants(id) on delete set null,
  kind text not null check (kind in ('image','video','document')),
  storage_path text,
  url text, -- URL pública/firmable
  mime_type text,
  caption text,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);
create index on public.product_media(product_id, sort);

create table public.product_relations (
  org_id uuid not null references public.organizations(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  related_id uuid not null references public.products(id) on delete cascade,
  kind text not null default 'related' check (kind in ('related','complement','alternative')),
  primary key (product_id, related_id, kind)
);

create table public.promotions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  description text not null default '',
  kind text not null check (kind in ('percentage','fixed','free_shipping','free_assembly')),
  value numeric(10,2) not null default 0,
  category_id uuid references public.categories(id) on delete cascade,
  product_id uuid references public.products(id) on delete cascade,
  min_order_cents integer,
  starts_at timestamptz,
  ends_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Logística
-- ---------------------------------------------------------------------
create table public.shipping_zones (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  -- prefijos ("28", "280") o rangos ("28001-28080")
  postal_codes text[] not null,
  base_cost_cents integer not null default 0,
  per_extra_item_cents integer not null default 0,
  free_above_cents integer,
  upstairs_cost_cents integer not null default 0,
  per_floor_no_elevator_cents integer not null default 0,
  max_floors_no_elevator integer,
  assembly_base_cents integer not null default 0,
  lead_days_min integer not null default 3,
  lead_days_max integer not null default 7,
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

create table public.delivery_slots (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  zone_id uuid references public.shipping_zones(id) on delete cascade,
  date date not null,
  start_time time not null,
  end_time time not null,
  capacity integer not null default 1 check (capacity >= 0),
  booked integer not null default 0 check (booked >= 0),
  created_at timestamptz not null default now(),
  check (booked <= capacity)
);
create index on public.delivery_slots(org_id, date);

-- ---------------------------------------------------------------------
-- CRM
-- ---------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  wa_id text not null, -- número internacional sin '+'
  name text,
  profile_name text, -- nombre de perfil de WhatsApp
  email text,
  language text,
  stage text not null default 'new' check (stage in ('new','interested','awaiting_reply','high_intent','negotiating','pending_payment','won','recurring','lost')),
  stage_locked boolean not null default false, -- el vendedor fijó la etapa manualmente
  intent_score integer not null default 0 check (intent_score between 0 and 100),
  assigned_to uuid,
  budget_min_cents integer,
  budget_max_cents integer,
  interests jsonb not null default '[]'::jsonb, -- [{product_id, name, at}]
  tags text[] not null default '{}',
  marketing_opt_in boolean not null default false,
  marketing_opt_in_at timestamptz,
  opted_out_at timestamptz,
  last_contact_at timestamptz,
  last_inbound_at timestamptz,
  erased_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, wa_id)
);
create index on public.customers(org_id, stage);
create index on public.customers(org_id, last_contact_at desc);
create trigger trg_customers_touch before update on public.customers for each row execute function public.touch_updated_at();

create table public.customer_notes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  author_id uuid,
  body text not null,
  created_at timestamptz not null default now()
);

create table public.customer_addresses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  recipient_name text,
  line1 text not null,
  line2 text,
  city text not null,
  province text,
  postal_code text not null,
  floor text,
  has_elevator boolean,
  notes text,
  created_at timestamptz not null default now()
);

create table public.consents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  kind text not null check (kind in ('marketing','followups','data_processing')),
  granted boolean not null,
  source text not null, -- 'whatsapp_keyword','agent','import','api'
  evidence text,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Conversaciones y mensajes
-- ---------------------------------------------------------------------
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  whatsapp_account_id uuid not null references public.whatsapp_accounts(id) on delete cascade,
  mode text not null default 'auto' check (mode in ('auto','copilot','manual')),
  status text not null default 'open' check (status in ('open','pending','closed')),
  priority text not null default 'normal' check (priority in ('normal','high','urgent')),
  assigned_to uuid,
  handoff_reason text,
  handoff_at timestamptz,
  labels text[] not null default '{}',
  last_message_at timestamptz,
  last_message_preview text,
  last_inbound_at timestamptz, -- ventana de atención 24h
  unread_count integer not null default 0,
  ai_paused_until timestamptz, -- pausa temporal tras intervención humana
  summary text, -- resumen incremental para ahorrar tokens
  summary_upto timestamptz,
  sales_state jsonb not null default '{}'::jsonb, -- fase del embudo, datos recogidos, concesiones
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (customer_id, whatsapp_account_id)
);
create index on public.conversations(org_id, last_message_at desc);
create index on public.conversations(org_id, status, mode);
create trigger trg_conv_touch before update on public.conversations for each row execute function public.touch_updated_at();

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  sender text not null check (sender in ('customer','ai','agent','system','phone_app','automation')),
  author_id uuid,
  type text not null default 'text' check (type in ('text','image','audio','video','document','sticker','location','contacts','interactive','button','template','reaction','unsupported','system')),
  body text,
  media jsonb, -- {wa_media_id, mime_type, storage_path, filename, caption, sha256}
  transcript text, -- transcripción de audio / descripción de imagen
  wa_message_id text,
  reply_to_wa_id text,
  status text not null default 'received' check (status in ('received','queued','sending','sent','delivered','read','failed','cancelled')),
  error text,
  ai_meta jsonb, -- tools usadas, tokens, motivo
  idempotency_key text,
  processed_at timestamptz, -- (entrantes) procesado por el motor IA
  created_at timestamptz not null default now(),
  status_updated_at timestamptz
);
create unique index messages_wa_id_uq on public.messages(org_id, wa_message_id) where wa_message_id is not null;
create unique index messages_idem_uq on public.messages(org_id, idempotency_key) where idempotency_key is not null;
create index on public.messages(conversation_id, created_at);
create index messages_unprocessed_idx on public.messages(conversation_id) where direction = 'in' and processed_at is null;
create index messages_body_trgm on public.messages using gin (body gin_trgm_ops);

create table public.ai_drafts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  body text not null,
  attachments jsonb not null default '[]'::jsonb, -- [{product_id, media_id}]
  status text not null default 'pending' check (status in ('pending','sent','discarded','superseded')),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz
);
create index on public.ai_drafts(conversation_id, status);

create table public.quick_replies (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  shortcut text not null,
  body text not null,
  created_at timestamptz not null default now(),
  unique (org_id, shortcut)
);

create table public.message_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  whatsapp_account_id uuid references public.whatsapp_accounts(id) on delete cascade,
  name text not null,
  language text not null,
  category text not null,
  status text not null,
  components jsonb not null default '[]'::jsonb,
  wa_template_id text,
  synced_at timestamptz not null default now(),
  unique (org_id, name, language)
);

create table public.webhook_events (
  id bigserial primary key,
  source text not null check (source in ('whatsapp','stripe','catalog')),
  event_key text not null,
  org_id uuid,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  error text,
  unique (source, event_key)
);
create index webhook_events_pending_idx on public.webhook_events(received_at) where processed_at is null;

-- ---------------------------------------------------------------------
-- Ventas: presupuestos, pedidos, pagos
-- ---------------------------------------------------------------------
create table public.quotes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  number text not null,
  customer_id uuid not null references public.customers(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete set null,
  status text not null default 'draft' check (status in ('draft','sent','accepted','expired','cancelled','pending_approval')),
  subtotal_cents integer not null,
  discount_cents integer not null default 0,
  shipping_cents integer not null default 0,
  assembly_cents integer not null default 0,
  total_cents integer not null,
  delivery_type text check (delivery_type in ('street','upstairs','pickup')),
  postal_code text,
  address jsonb,
  valid_until date,
  notes text,
  created_by_ai boolean not null default false,
  created_by uuid,
  created_at timestamptz not null default now(),
  unique (org_id, number)
);

create table public.quote_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  quote_id uuid not null references public.quotes(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  variant_id uuid references public.product_variants(id) on delete set null,
  name text not null,
  reference text,
  quantity integer not null check (quantity > 0),
  unit_price_cents integer not null,
  discount_cents integer not null default 0,
  total_cents integer not null
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  number text not null,
  customer_id uuid not null references public.customers(id) on delete restrict,
  quote_id uuid references public.quotes(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  status text not null default 'pending_payment' check (status in ('pending_confirmation','pending_payment','paid','confirmed','preparing','shipped','delivered','cancelled','returned')),
  payment_status text not null default 'unpaid' check (payment_status in ('unpaid','pending','paid','refunded','partially_refunded','failed')),
  subtotal_cents integer not null,
  discount_cents integer not null default 0,
  shipping_cents integer not null default 0,
  assembly_cents integer not null default 0,
  total_cents integer not null,
  delivery_type text check (delivery_type in ('street','upstairs','pickup')),
  delivery_address jsonb,
  delivery_slot_id uuid references public.delivery_slots(id) on delete set null,
  delivery_date date,
  tracking_note text,
  notes text,
  created_by_ai boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, number)
);
create index on public.orders(org_id, status, created_at desc);
create trigger trg_orders_touch before update on public.orders for each row execute function public.touch_updated_at();

create table public.order_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  variant_id uuid references public.product_variants(id) on delete set null,
  name text not null,
  reference text,
  quantity integer not null check (quantity > 0),
  unit_price_cents integer not null,
  discount_cents integer not null default 0,
  total_cents integer not null
);

create table public.order_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  status text not null,
  note text,
  notified_customer boolean not null default false,
  actor_id uuid,
  created_at timestamptz not null default now()
);

create table public.payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  provider text not null check (provider in ('stripe','manual','transfer','cash')),
  status text not null default 'pending' check (status in ('pending','paid','failed','expired','refunded')),
  amount_cents integer not null check (amount_cents > 0),
  currency text not null default 'EUR',
  stripe_session_id text unique,
  stripe_payment_intent text,
  url text,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete restrict,
  number text not null,
  issued_at timestamptz not null default now(),
  total_cents integer not null,
  tax_rate numeric(5,2) not null default 21,
  data jsonb not null,
  unique (org_id, number)
);

create table public.returns (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  reason text not null,
  status text not null default 'requested' check (status in ('requested','approved','rejected','received','refunded')),
  refund_cents integer,
  created_at timestamptz not null default now()
);

create table public.reservations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  variant_id uuid references public.product_variants(id) on delete set null,
  quantity integer not null default 1,
  status text not null default 'active' check (status in ('active','converted','expired','cancelled')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table public.stock_alerts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  variant_id uuid references public.product_variants(id) on delete cascade,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (customer_id, product_id, variant_id)
);

create table public.discount_requests (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  quantity integer not null default 1,
  list_price_cents integer not null,
  requested_price_cents integer,
  requested_pct numeric(5,2),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  approved_price_cents integer,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- Notificaciones, auditoría, consumo
-- ---------------------------------------------------------------------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid, -- null = todo el equipo
  kind text not null,
  priority text not null default 'normal' check (priority in ('low','normal','high','urgent')),
  title text not null,
  body text,
  link text,
  conversation_id uuid references public.conversations(id) on delete cascade,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index on public.notifications(org_id, created_at desc);

create table public.audit_logs (
  id bigserial primary key,
  org_id uuid,
  actor_type text not null check (actor_type in ('user','system','ai','api','webhook')),
  actor_id uuid,
  action text not null,
  entity text,
  entity_id text,
  data jsonb,
  ip text,
  created_at timestamptz not null default now()
);
create index on public.audit_logs(org_id, created_at desc);

create table public.usage_events (
  id bigserial primary key,
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('llm','transcription','embedding','whatsapp')),
  provider text not null,
  model text,
  input_tokens integer not null default 0,
  output_tokens integer not null default 0,
  cached_tokens integer not null default 0,
  units numeric not null default 0,
  cost_micros bigint not null default 0, -- millonésimas de USD (IA) o EUR (WhatsApp)
  currency text not null default 'USD',
  conversation_id uuid,
  meta jsonb,
  created_at timestamptz not null default now()
);
create index on public.usage_events(org_id, created_at desc);

-- ---------------------------------------------------------------------
-- Base de conocimiento (RAG híbrido: texto completo + vectores)
-- ---------------------------------------------------------------------
create table public.kb_documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('faq','policy','pdf','catalog','rates','shipping','sales_argument','example_conversation','seller_reply','approved_answer','other')),
  title text not null,
  content text not null default '',
  question text, -- para faq / approved_answer
  storage_path text,
  status text not null default 'active' check (status in ('processing','active','archived','error')),
  authorized boolean not null default true, -- conversaciones de ejemplo: autorización registrada
  source_message_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_kb_touch before update on public.kb_documents for each row execute function public.touch_updated_at();

create table public.kb_chunks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  document_id uuid not null references public.kb_documents(id) on delete cascade,
  chunk_index integer not null,
  content text not null,
  tsv tsvector generated always as (to_tsvector('spanish', public.f_unaccent(content))) stored,
  embedding vector(1536),
  created_at timestamptz not null default now()
);
create index kb_chunks_tsv_idx on public.kb_chunks using gin(tsv);
create index kb_chunks_org_idx on public.kb_chunks(org_id);
create index kb_chunks_embedding_idx on public.kb_chunks using hnsw (embedding vector_cosine_ops);

-- ---------------------------------------------------------------------
-- Automatizaciones
-- ---------------------------------------------------------------------
create table public.automations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  description text not null default '',
  enabled boolean not null default false,
  -- {"event":"no_reply","delay_hours":24} | {"event":"quote_sent","delay_hours":48} | ...
  trigger jsonb not null,
  -- [{"field":"customer.stage","op":"in","value":["interested"]}]
  conditions jsonb not null default '[]'::jsonb,
  -- [{"type":"send_message","text":"..."},{"type":"send_template","name":"...","language":"es"},{"type":"set_stage","value":"lost"},{"type":"notify_team"},{"type":"add_tag","value":"..."}]
  actions jsonb not null,
  quiet_hours jsonb not null default '{"start":"21:00","end":"09:30"}'::jsonb,
  max_runs_per_customer integer not null default 1,
  cooldown_hours integer not null default 72,
  requires_marketing_consent boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger trg_auto_touch before update on public.automations for each row execute function public.touch_updated_at();

create table public.automation_runs (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  automation_id uuid not null references public.automations(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete cascade,
  dedupe_key text not null,
  status text not null default 'scheduled' check (status in ('scheduled','done','skipped','failed','cancelled')),
  scheduled_for timestamptz not null,
  executed_at timestamptz,
  result text,
  created_at timestamptz not null default now(),
  unique (org_id, dedupe_key)
);
create index automation_runs_due_idx on public.automation_runs(scheduled_for) where status = 'scheduled';
