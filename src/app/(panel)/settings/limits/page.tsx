import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { Notice, Page, Panel, Section, Stat, Table, Td, Th } from "@/components/ui";
import { SettingsHeader } from "@/components/settings/header";
import { microsToMoney } from "@/lib/format";

export const metadata = { title: "Uso y límites" };

export default async function LimitsPage() {
  const ctx = await requirePage("admin");
  const sql = db();
  const [o] = await sql`select ai_monthly_budget_cents, wa_rates from organizations where id = ${ctx.orgId}`;
  const byModel = await sql`select kind, provider, coalesce(model, '—') as model, count(*)::int as calls, sum(input_tokens)::bigint as input, sum(output_tokens)::bigint as output,
      sum(cached_tokens)::bigint as cached, sum(units)::numeric as units, sum(cost_micros)::bigint as micros, max(currency) as currency
    from usage_events where org_id = ${ctx.orgId} and created_at >= date_trunc('month', now()) group by 1, 2, 3 order by micros desc`;
  const byTier = await sql`select coalesce(tier, 'sin nivel') as tier, count(*)::int as calls, sum(cost_micros)::bigint as micros
    from usage_events where org_id = ${ctx.orgId} and kind = 'llm' and created_at >= date_trunc('month', now()) group by 1 order by 2 desc`;
  const accounts = await sql`select display_phone, messaging_limit, quality_rating from whatsapp_accounts where org_id = ${ctx.orgId} and status = 'connected'`;
  const [counts] = await sql`select
      (select count(*)::int from messages where org_id = ${ctx.orgId} and direction = 'in' and created_at >= date_trunc('month', now())) as inbound,
      (select count(*)::int from messages where org_id = ${ctx.orgId} and direction = 'out' and sender = 'ai' and created_at >= date_trunc('month', now())) as ai_out,
      (select count(*)::int from messages where org_id = ${ctx.orgId} and direction = 'out' and sender <> 'ai' and created_at >= date_trunc('month', now())) as human_out`;
  const aiMicros = byModel.filter((r) => r.kind !== "whatsapp").reduce((a, r) => a + Number(r.micros), 0);
  const waRows = byModel.filter((r) => r.kind === "whatsapp");
  const waMicros = waRows.reduce((a, r) => a + Number(r.micros), 0);
  const pct = o.ai_monthly_budget_cents ? Math.min(100, Math.round((aiMicros / 10_000 / o.ai_monthly_budget_cents) * 100)) : 0;
  const rates = o.wa_rates as Record<string, number | string>;
  return (
    <>
      <SettingsHeader active="/settings/limits" />
      <Page className="max-w-5xl">
        <Panel className="mb-8 grid grid-cols-2 divide-line md:grid-cols-4 md:divide-x">
          <Stat label="IA este mes" value={microsToMoney(aiMicros, "USD")} sub={`${pct} % de ${microsToMoney(o.ai_monthly_budget_cents * 10_000, "USD")}`} tone={pct >= 100 ? "danger" : pct >= 80 ? "warn" : undefined} />
          <Stat label="WhatsApp este mes" value={microsToMoney(waMicros, String(rates.currency ?? "USD"))} sub="mensajes facturables (estimado)" />
          <Stat label="Mensajes recibidos" value={counts.inbound.toLocaleString("es-ES")} />
          <Stat label="Respuestas IA / equipo" value={`${counts.ai_out.toLocaleString("es-ES")} / ${counts.human_out.toLocaleString("es-ES")}`} />
        </Panel>
        {pct >= 80 && <div className="mb-6"><Notice tone={pct >= 100 ? "danger" : "warn"}>{pct >= 100 ? "Presupuesto de IA agotado: las conversaciones nuevas pasan al equipo hasta el próximo mes o hasta que amplíes el límite en Seguridad comercial." : "Has consumido más del 80 % del presupuesto mensual de IA."}</Notice></div>}
        <Section title="Respuestas por nivel" description="Directas: contestadas desde tus datos sin IA (coste cero). Económico, intermedio y avanzado: el modelo elegido según la dificultad del mensaje.">
          {byTier.length === 0 ? <p className="text-[13px] text-ink-3">Sin respuestas este mes.</p> : (
            <Table>
              <thead><tr><Th>Nivel</Th><Th className="text-right">Llamadas</Th><Th className="text-right">Coste</Th><Th className="text-right">Coste medio</Th></tr></thead>
              <tbody>
                {byTier.map((r) => (
                  <tr key={r.tier}>
                    <Td>{({ direct: "Directa (sin IA)", economy: "Económico", standard: "Intermedio", advanced: "Avanzado" } as Record<string, string>)[r.tier] ?? r.tier}</Td>
                    <Td className="text-right tabular">{r.calls.toLocaleString("es-ES")}</Td>
                    <Td className="text-right tabular">{microsToMoney(Number(r.micros), "USD")}</Td>
                    <Td className="text-right tabular">{microsToMoney(r.calls ? Math.round(Number(r.micros) / r.calls) : 0, "USD")}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
        <Section title="Consumo por modelo" description="Registrado en cada llamada con los tokens reales devueltos por el proveedor, incluida la caché de prompts.">
          {byModel.length === 0 ? <p className="text-[13px] text-ink-3">Sin consumo este mes.</p> : (
            <Table>
              <thead><tr><Th>Servicio</Th><Th className="text-right">Llamadas</Th><Th className="text-right">Tokens entrada</Th><Th className="text-right">En caché</Th><Th className="text-right">Salida</Th><Th className="text-right">Coste</Th></tr></thead>
              <tbody>
                {byModel.map((r, i) => (
                  <tr key={i}>
                    <Td>{r.kind === "whatsapp" ? `WhatsApp · ${r.model}` : `${r.provider} · ${r.model}`}<p className="text-[12px] text-ink-3">{({ llm: "Conversación", transcription: "Transcripción de audio", embedding: "Indexación", whatsapp: "Mensajes" } as Record<string, string>)[r.kind]}</p></Td>
                    <Td className="text-right tabular">{r.calls.toLocaleString("es-ES")}</Td>
                    <Td className="text-right tabular">{Number(r.input).toLocaleString("es-ES")}</Td>
                    <Td className="text-right tabular">{Number(r.cached).toLocaleString("es-ES")}</Td>
                    <Td className="text-right tabular">{Number(r.output).toLocaleString("es-ES")}</Td>
                    <Td className="text-right tabular">{microsToMoney(Number(r.micros), r.currency)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </Section>
        <Section title="WhatsApp" description="Límites que fija Meta según la calidad del número. Las tarifas por mensaje son estimaciones configurables por la plataforma; la factura oficial es la de Meta.">
          {accounts.length === 0 ? <p className="text-[13px] text-ink-3">Sin número conectado.</p> : (
            <ul className="grid gap-1 text-[13px]">
              {accounts.map((a, i) => <li key={i}><span className="tabular">{a.display_phone}</span> · límite {a.messaging_limit ?? "sin datos"} · calidad {a.quality_rating ?? "sin datos"}</li>)}
            </ul>
          )}
          <p className="mt-3 text-[12.5px] text-ink-2">Tarifas aplicadas: marketing {String(rates.marketing)} · utilidad {String(rates.utility)} · autenticación {String(rates.authentication)} {String(rates.currency)} por mensaje. Las respuestas de servicio dentro de la ventana de 24 h no tienen coste.</p>
        </Section>
        <Section title="Protecciones del sistema">
          <ul className="grid list-disc gap-1 pl-4 text-[13px] text-ink-2">
            <li>Límite de peticiones por número de cliente para evitar abusos y bucles.</li>
            <li>Un solo proceso de IA por conversación a la vez; los mensajes seguidos se agrupan.</li>
            <li>Reintentos con espera progresiva ante errores temporales de Meta o del proveedor de IA.</li>
            <li>Los mensajes con estado incierto no se reenvían automáticamente, para no duplicar.</li>
          </ul>
        </Section>
      </Page>
    </>
  );
}
