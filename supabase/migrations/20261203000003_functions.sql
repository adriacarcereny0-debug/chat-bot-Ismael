-- =====================================================================
-- Funciones de servidor: altas atómicas, retención RGPD, métricas
-- =====================================================================

-- Alta de organización con configuración por defecto
create or replace function public.create_organization(p_name text, p_slug text, p_owner uuid, p_plan_code text default 'starter')
returns uuid language plpgsql as $$
declare v_org uuid; v_plan uuid;
begin
  select id into v_plan from public.plans where code = p_plan_code;
  insert into public.organizations(name, slug, plan_id) values (p_name, p_slug, v_plan) returning id into v_org;
  insert into public.memberships(org_id, user_id, role) values (v_org, p_owner, 'owner');
  insert into public.ai_settings(org_id) values (v_org);
  insert into public.negotiation_settings(org_id) values (v_org);
  insert into public.subscriptions(org_id, plan_id, status) values (v_org, v_plan, 'trialing');
  insert into public.categories(org_id, name, slug, synonyms, sort) values
    (v_org, 'Sofás', 'sofas', array['sofa','sofas','sillon','chaise longue','rinconera','chaiselongue'], 1),
    (v_org, 'Canapés', 'canapes', array['canape','canapes','canape abatible','base tapizada'], 2),
    (v_org, 'Colchones', 'colchones', array['colchon','colchones','viscoelastico','muelles'], 3),
    (v_org, 'Camas', 'camas', array['cama','camas','cabecero','somier','litera'], 4),
    (v_org, 'Armarios', 'armarios', array['armario','armarios','ropero','vestidor'], 5),
    (v_org, 'Mesas', 'mesas', array['mesa','mesas','mesa comedor','mesa centro','mesa de centro'], 6),
    (v_org, 'Sillas', 'sillas', array['silla','sillas','taburete'], 7),
    (v_org, 'Muebles de salón', 'salon', array['mueble tv','mueble salon','aparador','vitrina','estanteria','salon'], 8);
  return v_org;
end $$;

-- Borrado RGPD (derecho de supresión): anonimiza cliente y conversaciones
create or replace function public.erase_customer(p_org uuid, p_customer uuid) returns void
language plpgsql as $$
begin
  update public.messages m set body = '[eliminado por solicitud RGPD]', media = null, transcript = null, ai_meta = null
    from public.conversations c
    where c.id = m.conversation_id and c.customer_id = p_customer and c.org_id = p_org;
  update public.conversations set summary = null, last_message_preview = null, sales_state = '{}'::jsonb
    where customer_id = p_customer and org_id = p_org;
  delete from public.customer_notes where customer_id = p_customer and org_id = p_org;
  delete from public.customer_addresses where customer_id = p_customer and org_id = p_org;
  delete from public.stock_alerts where customer_id = p_customer and org_id = p_org;
  update public.automation_runs set status = 'cancelled' where customer_id = p_customer and org_id = p_org and status = 'scheduled';
  update public.customers set
    name = null, profile_name = null, email = null, interests = '[]'::jsonb, tags = '{}',
    wa_id = 'erased-' || id::text, marketing_opt_in = false, erased_at = now(), opted_out_at = coalesce(opted_out_at, now())
  where id = p_customer and org_id = p_org;
end $$;

-- Retención: elimina contenido de mensajes antiguos según la política de cada empresa
create or replace function public.apply_retention() returns integer
language plpgsql as $$
declare n integer;
begin
  with o as (select id, retention_days from public.organizations)
  update public.messages m set body = '[expirado por política de retención]', media = null, transcript = null
  from o
  where m.org_id = o.id and m.created_at < now() - make_interval(days => o.retention_days)
    and m.body is distinct from '[expirado por política de retención]';
  get diagnostics n = row_count;
  delete from public.webhook_events where received_at < now() - interval '30 days' and processed_at is not null;
  return n;
end $$;

-- Reserva atómica de franja de entrega
create or replace function public.book_delivery_slot(p_org uuid, p_slot uuid) returns boolean
language plpgsql as $$
declare ok boolean;
begin
  update public.delivery_slots set booked = booked + 1
    where id = p_slot and org_id = p_org and booked < capacity and date >= current_date
  returning true into ok;
  return coalesce(ok, false);
end $$;

-- Planes por defecto
insert into public.plans(code, name, price_monthly_cents, limits) values
  ('starter', 'Starter', 9900, '{"max_users":3,"max_products":500,"max_ai_cost_cents":5000,"max_conversations_month":1500}'),
  ('pro', 'Pro', 24900, '{"max_users":10,"max_products":5000,"max_ai_cost_cents":20000,"max_conversations_month":8000}'),
  ('enterprise', 'Enterprise', 0, '{"max_users":100,"max_products":100000,"max_ai_cost_cents":200000,"max_conversations_month":100000}')
on conflict (code) do nothing;
