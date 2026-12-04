-- Tarifas de WhatsApp por mensaje facturable (por categoría). Valores iniciales:
-- España, Cloud API (USD) según tablas publicadas en 2026 — VERIFICAR con la
-- tarifa oficial de Meta y ajustar desde el panel de superadministración.
alter table public.organizations
  add column if not exists wa_rates jsonb not null default '{"currency":"USD","marketing":0.0707,"utility":0.02,"authentication":0.0396}'::jsonb,
  add column if not exists store_address text,
  add column if not exists store_hours_text text;

-- Respuestas para la bandeja: borradores/copiloto y bloqueo de "IA pensando"
alter table public.conversations add column if not exists ai_status text not null default 'idle' check (ai_status in ('idle','thinking','error'));
alter table public.conversations add column if not exists language text;
