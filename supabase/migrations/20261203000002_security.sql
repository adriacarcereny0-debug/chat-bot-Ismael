-- =====================================================================
-- Row Level Security, funciones de autorización, Realtime y Storage
-- =====================================================================

create or replace function public.is_platform_admin() returns boolean
  language sql stable security definer set search_path = public
  as $$ select exists(select 1 from public.platform_admins where user_id = auth.uid()) $$;

create or replace function public.is_org_member(p_org uuid) returns boolean
  language sql stable security definer set search_path = public
  as $$ select exists(
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = auth.uid() and m.active
  ) $$;

create or replace function public.has_org_role(p_org uuid, p_roles text[]) returns boolean
  language sql stable security definer set search_path = public
  as $$ select exists(
    select 1 from public.memberships m
    where m.org_id = p_org and m.user_id = auth.uid() and m.active and m.role = any(p_roles)
  ) $$;

revoke all on function public.next_counter(uuid, text) from public;

do $$
declare
  t text;
  member_read text[] := array[
    'organizations','subscriptions','whatsapp_accounts','ai_settings','negotiation_settings',
    'categories','products','product_variants','product_media','product_relations','promotions',
    'shipping_zones','delivery_slots','customers','customer_notes','customer_addresses','consents',
    'conversations','messages','ai_drafts','quick_replies','message_templates',
    'quotes','quote_items','orders','order_items','order_events','payments','invoices','returns',
    'reservations','stock_alerts','discount_requests','notifications',
    'kb_documents','kb_chunks','automations','automation_runs','memberships','usage_events'
  ];
begin
  foreach t in array member_read loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- Tablas sólo de servidor (sin políticas => sin acceso desde clientes)
alter table public.plans enable row level security;
alter table public.platform_admins enable row level security;
alter table public.profiles enable row level security;
alter table public.invitations enable row level security;
alter table public.org_counters enable row level security;
alter table public.integration_credentials enable row level security;
alter table public.api_keys enable row level security;
alter table public.product_private enable row level security;
alter table public.webhook_events enable row level security;
alter table public.audit_logs enable row level security;

create policy plans_read on public.plans for select to authenticated using (active);

create policy profiles_self on public.profiles for select to authenticated
  using (user_id = auth.uid() or exists (
    select 1 from public.memberships a join public.memberships b on a.org_id = b.org_id
    where a.user_id = auth.uid() and b.user_id = profiles.user_id and a.active
  ));

create policy org_read on public.organizations for select to authenticated
  using (public.is_org_member(id) or public.is_platform_admin());

create policy memberships_read on public.memberships for select to authenticated
  using (user_id = auth.uid() or public.is_org_member(org_id) or public.is_platform_admin());

-- Lectura para miembros de la organización
do $$
declare t text;
begin
  foreach t in array array[
    'subscriptions','whatsapp_accounts','ai_settings','negotiation_settings',
    'categories','products','product_variants','product_media','product_relations','promotions',
    'shipping_zones','delivery_slots','customers','customer_notes','customer_addresses','consents',
    'conversations','messages','ai_drafts','quick_replies','message_templates',
    'quotes','quote_items','orders','order_items','order_events','payments','invoices','returns',
    'reservations','stock_alerts','discount_requests',
    'kb_documents','kb_chunks','automations','automation_runs'
  ] loop
    execute format(
      'create policy %I on public.%I for select to authenticated using (public.is_org_member(org_id))',
      t || '_member_read', t);
  end loop;
end $$;

-- Escritura directa desde cliente sólo en tablas operativas y según rol.
-- (El panel escribe a través del servidor, que vuelve a validar permisos.)
do $$
declare t text;
begin
  foreach t in array array['customer_notes','quick_replies'] loop
    execute format(
      'create policy %I on public.%I for all to authenticated using (public.has_org_role(org_id, array[''owner'',''admin'',''manager'',''agent''])) with check (public.has_org_role(org_id, array[''owner'',''admin'',''manager'',''agent'']))',
      t || '_agent_write', t);
  end loop;
end $$;

create policy notifications_read on public.notifications for select to authenticated
  using (public.is_org_member(org_id) and (user_id is null or user_id = auth.uid()));
create policy notifications_mark on public.notifications for update to authenticated
  using (public.is_org_member(org_id) and (user_id is null or user_id = auth.uid()))
  with check (public.is_org_member(org_id));

create policy usage_admin_read on public.usage_events for select to authenticated
  using (public.has_org_role(org_id, array['owner','admin']));

-- Credenciales cifradas: nunca legibles desde el cliente (sin política)
-- whatsapp_accounts: ocultar el token cifrado a nivel de columna
revoke select (access_token_enc) on public.whatsapp_accounts from authenticated, anon;

-- ---------------------------------------------------------------------
-- Realtime (sólo si existe la publicación de Supabase)
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.messages, public.conversations, public.notifications, public.ai_drafts;
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Storage (sólo en Supabase). Rutas: {org_id}/...
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'storage' and table_name = 'buckets') then
    insert into storage.buckets (id, name, public) values
      ('product-media', 'product-media', false),
      ('chat-media', 'chat-media', false),
      ('kb-files', 'kb-files', false),
      ('exports', 'exports', false)
    on conflict (id) do nothing;

    execute $p$
      create policy "org members read own media" on storage.objects for select to authenticated
      using (bucket_id in ('product-media','chat-media','kb-files')
             and public.is_org_member(((storage.foldername(name))[1])::uuid))
    $p$;
  end if;
end $$;
