import "server-only";
import { db } from "@/lib/db";
import { salesEnabled } from "@/lib/env";
import { providerKey } from "@/ai/providers";

export type StepKey = "company" | "whatsapp" | "catalog" | "prices" | "shipping" | "ai" | "test" | "activate";
export interface Step { key: StepKey; title: string; done: boolean; detail: string; href: string; cta: string }

/** Estado del asistente de configuración, calculado a partir de los datos reales (no de casillas). */
export async function setupSteps(orgId: string): Promise<{ steps: Step[]; aiKey: boolean; testMode: boolean; aiEnabled: boolean }> {
  const sql = db();
  const [r] = await sql`select o.name, o.store_address, o.test_mode, o.ai_enabled, o.onboarding,
      (select count(*)::int from whatsapp_accounts w where w.org_id = o.id and w.status = 'connected') as wa,
      (select bool_or(coexistence) from whatsapp_accounts w where w.org_id = o.id and w.status = 'connected') as coexistence,
      (select count(*)::int from products p where p.org_id = o.id and p.active) as products,
      (select count(*)::int from products p where p.org_id = o.id and p.active and exists (select 1 from product_media m where m.product_id = p.id)) as with_photos,
      (select count(*)::int from shipping_zones z where z.org_id = o.id) as zones,
      (select count(*)::int from messages m join conversations c on c.id = m.conversation_id where c.org_id = o.id and c.is_sandbox and m.direction = 'out') as sim_replies
    from organizations o where o.id = ${orgId}`;
  const ob = (r.onboarding ?? {}) as Record<string, boolean>;
  const aiKey = !!(await providerKey(orgId, "anthropic")) || !!(await providerKey(orgId, "openai"));
  const steps: Step[] = [
    { key: "company", title: "Crea tu empresa", done: !!r.store_address, detail: r.store_address ? `${r.name} · ${r.store_address}` : "Falta la dirección de la tienda (la IA la usa cuando un cliente pregunta dónde estáis).", href: "/settings", cta: "Completar datos" },
    { key: "whatsapp", title: "Conecta tu WhatsApp Business", done: r.wa > 0, detail: r.wa > 0 ? (r.coexistence ? "Conectado en coexistencia: puedes seguir usando la app WhatsApp Business en el móvil." : "Número conectado.") : "Con el registro oficial de Meta. Si ya usas la app WhatsApp Business, elige conservarla (coexistencia).", href: "/settings/whatsapp", cta: "Conectar" },
    { key: "catalog", title: "Importa tus muebles", done: r.products > 0, detail: r.products > 0 ? `${r.products} productos activos, ${r.with_photos} con foto.` : "Sube un Excel/CSV o crea los productos uno a uno.", href: "/products/import", cta: "Importar catálogo" },
    { key: "prices", title: "Precios y descuentos", done: !!ob.prices, detail: ob.prices ? "Reglas de negociación revisadas." : "Decide cuánto descuento puede ofrecer la IA (por defecto, ninguno sin aprobación).", href: "/ai/negotiation", cta: "Revisar" },
    { key: "shipping", title: "Transporte", done: r.zones > 0, detail: r.zones > 0 ? `${r.zones} zona(s) de entrega.` : "Zonas por código postal, precios de envío y montaje.", href: "/logistics", cta: "Configurar" },
    { key: "ai", title: "Conecta y personaliza la IA", done: !!ob.ai && aiKey, detail: aiKey ? (ob.ai ? "Personalidad, horario y políticas guardados." : "Nombre, tono, horario y políticas de tu tienda.") : "Primero conecta tu cuenta de IA (Claude de Anthropic): la guía paso a paso está en Ajustes → Integraciones.", href: aiKey ? "/ai" : "/settings/integrations", cta: aiKey ? "Personalizar" : "Conectar IA" },
    { key: "test", title: "Prueba el chatbot", done: r.sim_replies > 0, detail: "Escribe como si fueras un cliente. Usa tus datos reales, pero no envía nada por WhatsApp.", href: "/setup#simulador", cta: "Probar" },
    { key: "activate", title: "Activa las respuestas automáticas", done: !r.test_mode && r.ai_enabled && r.wa > 0, detail: r.test_mode ? "Ahora estás en modo prueba: no se envía nada a clientes reales." : "El asistente atiende a tus clientes.", href: "/setup#activar", cta: "Activar" },
  ];
  // Chatbot sencillo: sin precios negociables ni transporte que configurar
  const visible = salesEnabled() ? steps : steps.filter((st) => st.key !== "prices" && st.key !== "shipping");
  return { steps: visible, aiKey, testMode: r.test_mode, aiEnabled: r.ai_enabled };
}
