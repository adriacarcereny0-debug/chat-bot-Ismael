import { db } from "@/lib/db";
import { processConversation } from "./conversation-processor";
import { sendPending } from "./outbound";

/**
 * Simulador del panel: una conversación de prueba por empresa (is_sandbox) que recorre
 * EXACTAMENTE el mismo procesador que WhatsApp (catálogo, negociación, guarda de datos,
 * traspasos…), pero la puerta de envío la marca como «simulada»: nunca sale nada a Meta.
 * Funciona antes de conectar el número. Las conversaciones de prueba no aparecen en
 * bandeja, CRM, informes ni automatizaciones.
 */
export const SANDBOX_WA_ID = "000000000000";

export async function sandboxConversation(orgId: string): Promise<string> {
  const sql = db();
  const [cu] = await sql`insert into customers(org_id, wa_id, profile_name, is_sandbox, last_contact_at)
    values (${orgId}, ${SANDBOX_WA_ID}, 'Cliente de prueba', true, now())
    on conflict (org_id, wa_id) do update set is_sandbox = true returning id`;
  const [existing] = await sql`select id from conversations where org_id = ${orgId} and customer_id = ${cu.id} and is_sandbox order by created_at desc limit 1`;
  if (existing) return existing.id;
  const [c] = await sql`insert into conversations(org_id, customer_id, whatsapp_account_id, mode, is_sandbox)
    values (${orgId}, ${cu.id}, null, 'auto', true) returning id`;
  return c.id;
}

export async function simulateInbound(orgId: string, text: string): Promise<{ status: string }> {
  const sql = db();
  const conversationId = await sandboxConversation(orgId);
  await sql`insert into messages(org_id, conversation_id, direction, sender, type, body, wa_message_id, status)
    values (${orgId}, ${conversationId}, 'in', 'customer', 'text', ${text}, ${`sim.${crypto.randomUUID()}`}, 'received')`;
  await sql`update conversations set last_inbound_at = now(), last_message_at = now(), last_message_preview = ${text.slice(0, 120)} where id = ${conversationId}`;
  const r = await processConversation(conversationId);
  await sendPending(conversationId);
  return r;
}

/** Reinicia la prueba: borra la conversación de prueba (y presupuestos/pedidos que generó). */
export async function resetSandbox(orgId: string): Promise<void> {
  const sql = db();
  await sql.begin(async (tx) => {
    const convs = await tx`select c.id from conversations c where c.org_id = ${orgId} and c.is_sandbox`;
    const ids = convs.map((c) => c.id as string);
    if (!ids.length) return;
    // Devuelve el stock que hubieran reservado los pedidos de prueba
    const items = await tx`select oi.product_id, oi.variant_id, oi.quantity from order_items oi join orders o on o.id = oi.order_id
      where o.org_id = ${orgId} and o.conversation_id = any(${ids}::uuid[]) and o.status <> 'cancelled'`;
    for (const i of items) {
      if (i.variant_id) await tx`update product_variants set stock = stock + ${i.quantity} where id = ${i.variant_id}`;
      else await tx`update products set stock = stock + ${i.quantity} where id = ${i.product_id}`;
    }
    await tx`delete from quotes where org_id = ${orgId} and customer_id in (select id from customers where org_id = ${orgId} and is_sandbox)`;
    await tx`delete from conversations where id = any(${ids}::uuid[])`;
  });
}

export async function sandboxTranscript(orgId: string) {
  const sql = db();
  const [c] = await sql`select c.id, c.mode, c.handoff_reason from conversations c where c.org_id = ${orgId} and c.is_sandbox order by created_at desc limit 1`;
  if (!c) return { conversation: null, messages: [] };
  const messages = await sql`select id, direction, sender, body, status, error, ai_meta, created_at from messages where conversation_id = ${c.id} order by created_at, id`;
  return { conversation: c, messages };
}
