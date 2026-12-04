import { describe, expect, it } from "vitest";
import { buildSystemPrompt, type AiSettingsRow, type OrgRow } from "@/ai/prompt";
import { SALES_TOOLS, toolsForMode } from "@/ai/tools";

const settings = {
  assistant_name: "Lucía",
  personality: "Amable",
  tone: "cercano",
  languages: ["es"],
  custom_instructions: "",
  sales_goals: "Vender colchones",
  business_hours: {},
  return_policy: "",
  shipping_policy: "",
  payment_methods: "",
  special_conditions: "",
  autonomy: "standard",
  max_reply_chars: 600,
} as unknown as AiSettingsRow;
const org = { name: "Muebles Test", store_address: "Calle Mayor 1", store_hours_text: "" } as unknown as OrgRow;

describe("chatbot sencillo (sin módulo de ventas)", () => {
  it("la IA no recibe herramientas de presupuestos, pedidos, pagos, envíos ni descuentos", () => {
    const names = toolsForMode("auto", false).map((t) => t.name);
    for (const t of SALES_TOOLS) expect(names).not.toContain(t);
    expect(names).toEqual(expect.arrayContaining(["search_products", "get_product_details", "send_product_media", "search_knowledge", "request_human"]));
  });

  it("con ventas activadas sí las recibe", () => {
    expect(toolsForMode("auto", true).map((t) => t.name)).toEqual(expect.arrayContaining([...SALES_TOOLS]));
  });

  it("las instrucciones piden pasar a una persona para comprar y no mencionan herramientas de venta", () => {
    const p = buildSystemPrompt(settings, org, false);
    for (const t of SALES_TOOLS) expect(p).not.toContain(t);
    expect(p).not.toContain("Vender colchones");
    expect(p).toMatch(/quiere comprar.*request_human/s);
    const full = buildSystemPrompt(settings, org, true);
    expect(full).toContain("create_order");
  });
});
