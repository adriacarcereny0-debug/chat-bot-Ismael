-- Seguridad comercial, modo prueba, parada de emergencia y optimización de costes de IA

-- ── Parada de emergencia, modo prueba y límites de gasto por empresa ─────────
alter table public.organizations
  add column if not exists ai_enabled boolean not null default true,
  add column if not exists ai_disabled_at timestamptz,
  add column if not exists ai_disabled_by uuid,
  add column if not exists test_mode boolean not null default true,
  add column if not exists test_numbers text[] not null default '{}',
  add column if not exists ai_daily_budget_cents integer not null default 1000 check (ai_daily_budget_cents >= 0),
  add column if not exists onboarding jsonb not null default '{}'::jsonb;

-- Empresas existentes: no cambiar su comportamiento (las nuevas empiezan en modo prueba)
update public.organizations set test_mode = false where created_at < now();

-- Parada global de la plataforma (superadministración)
create table if not exists public.platform_flags (
  key text primary key,
  value jsonb not null,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.platform_flags enable row level security;
-- Sin políticas: sólo el backend (service role / conexión directa) puede leerla o escribirla.
insert into public.platform_flags(key, value) values ('ai_enabled', 'true'::jsonb) on conflict do nothing;

-- ── Conversaciones de prueba (simulador del panel) e intervención humana ─────
alter table public.conversations
  add column if not exists is_sandbox boolean not null default false,
  add column if not exists manual_since timestamptz;
-- El simulador funciona antes de conectar WhatsApp: sólo sus conversaciones pueden ir sin número
alter table public.conversations alter column whatsapp_account_id drop not null;
alter table public.conversations drop constraint if exists conversations_account_required;
alter table public.conversations add constraint conversations_account_required check (is_sandbox or whatsapp_account_id is not null);
alter table public.customers add column if not exists is_sandbox boolean not null default false;

-- manual_since = momento en que la conversación pasó a manual. La puerta de envío
-- cancela los mensajes de IA/automatización creados antes de ese instante.
create or replace function public.track_manual_since() returns trigger language plpgsql as $$
begin
  if new.mode = 'manual' and (tg_op = 'INSERT' or old.mode is distinct from 'manual') then
    new.manual_since := now();
  elsif new.mode <> 'manual' then
    new.manual_since := null;
  end if;
  return new;
end $$;
drop trigger if exists trg_conv_manual_since on public.conversations;
create trigger trg_conv_manual_since before insert or update of mode on public.conversations
  for each row execute function public.track_manual_since();
update public.conversations set manual_since = coalesce(handoff_at, updated_at, now()) where mode = 'manual' and manual_since is null;

-- ── Estados de mensaje: simulado (modo prueba / simulador) ───────────────────
alter table public.messages drop constraint if exists messages_status_check;
alter table public.messages add constraint messages_status_check
  check (status in ('received','queued','sending','sent','delivered','read','failed','cancelled','simulated'));

-- ── Enrutado de modelos por nivel ───────────────────────────────────────────
alter table public.ai_settings
  add column if not exists routing_enabled boolean not null default true,
  add column if not exists model_economy text,
  add column if not exists model_advanced text,
  add column if not exists direct_answers boolean not null default true,
  add column if not exists greeting_message text;

-- El modelo principal pasa a ser el intermedio (antes: el más caro por defecto)
alter table public.ai_settings alter column model set default 'claude-sonnet-5-5';
update public.ai_settings set model = 'claude-sonnet-5-5', model_economy = coalesce(model_economy, 'claude-haiku-5-5'), model_advanced = coalesce(model_advanced, 'claude-opus-5-5')
  where provider = 'anthropic' and model = 'claude-opus-5-5';
update public.ai_settings set model_economy = coalesce(model_economy, 'claude-haiku-5-5'), model_advanced = coalesce(model_advanced, 'claude-opus-5-5') where provider = 'anthropic';

-- Uso: nivel de modelo y respuestas sin IA
alter table public.usage_events add column if not exists tier text;

-- Pedidos duplicados: como máximo un pedido vivo por presupuesto (respaldo del bloqueo en la aplicación)
create unique index if not exists orders_one_live_per_quote on public.orders(quote_id) where quote_id is not null and status <> 'cancelled';
