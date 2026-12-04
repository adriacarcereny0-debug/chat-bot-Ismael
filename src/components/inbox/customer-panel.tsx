import Link from "next/link";
import { salesEnabled } from "@/lib/env";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { Badge, Input, Select, Textarea } from "@/components/ui";
import { addCustomerNote, updateCustomer } from "@/server/actions/inbox";
import { STAGES } from "@/domain/crm/classifier";
import { formatMoney, relTime, dateOnly } from "@/lib/format";

type Detail = NonNullable<Awaited<ReturnType<typeof import("@/server/queries/inbox").conversationDetail>>>;

const ORDER_STATUS: Record<string, string> = { pending_confirmation: "Por confirmar", pending_payment: "Pendiente de pago", paid: "Pagado", confirmed: "Confirmado", preparing: "Preparando", shipped: "En reparto", delivered: "Entregado", cancelled: "Cancelado", returned: "Devuelto" };

export function CustomerPanel({ d, currency }: { d: Detail; currency: string }) {
  const c = d.conv;
  const s = (c.sales_state ?? {}) as { offer?: { totalCents: number; expiresAt: string }; quote?: { number: string; total: number }; postalCode?: string; shown?: { name: string; price: number }[] };
  return (
    <div className="grid gap-5 p-4 text-[13px]">
      <section>
        <div className="flex items-center justify-between">
          <h3 className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Cliente</h3>
          <Link href={`/crm/${c.customer_id}`} className="text-[12px] text-ink-2 hover:text-ink">
            Ficha
          </Link>
        </div>
        <ActionForm action={updateCustomer} className="mt-2 grid gap-2">
          <input type="hidden" name="customer_id" value={c.customer_id} />
          <Input name="name" defaultValue={c.name ?? ""} placeholder={c.profile_name ?? "Nombre"} aria-label="Nombre" />
          <Input name="email" type="email" defaultValue={c.email ?? ""} placeholder="Email" aria-label="Email" />
          <Select name="stage" defaultValue={c.stage} aria-label="Etapa">
            {STAGES.map((st) => (
              <option key={st.id} value={st.id}>
                {st.label}
              </option>
            ))}
          </Select>
          <Input name="tags" defaultValue={(c.tags as string[]).join(", ")} placeholder="Etiquetas, separadas por comas" aria-label="Etiquetas" />
          <div className="flex items-center justify-between">
            <span className="text-[12px] text-ink-3">
              Intención {c.intent_score}/100{c.stage_locked ? " · etapa fijada" : ""}
            </span>
            <SubmitButton size="sm" variant="secondary">
              Guardar
            </SubmitButton>
          </div>
        </ActionForm>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12.5px]">
          <dt className="text-ink-3">Teléfono</dt>
          <dd>+{c.wa_id}</dd>
          <dt className="text-ink-3">Cliente desde</dt>
          <dd>{dateOnly(c.customer_since)}</dd>
          {(c.budget_min_cents || c.budget_max_cents) && (
            <>
              <dt className="text-ink-3">Presupuesto</dt>
              <dd>
                {c.budget_min_cents ? formatMoney(c.budget_min_cents, currency) : "—"} – {c.budget_max_cents ? formatMoney(c.budget_max_cents, currency) : "—"}
              </dd>
            </>
          )}
          {s.postalCode && (
            <>
              <dt className="text-ink-3">C. postal</dt>
              <dd>{s.postalCode}</dd>
            </>
          )}
          <dt className="text-ink-3">Comercial</dt>
          <dd>{c.opted_out_at ? <Badge tone="danger">Baja</Badge> : c.marketing_opt_in ? <Badge tone="accent">Acepta</Badge> : <span className="text-ink-3">Sin consentimiento</span>}</dd>
        </dl>
      </section>

      {(s.offer || s.quote || (s.shown?.length ?? 0) > 0) && (
        <section>
          <h3 className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Venta en curso</h3>
          <ul className="mt-2 grid gap-1 text-[12.5px]">
            {s.quote && (
              <li>
                Presupuesto {s.quote.number}: <span className="font-medium">{formatMoney(s.quote.total, currency)}</span>
              </li>
            )}
            {s.offer && (
              <li>
                Oferta: <span className="font-medium">{formatMoney(s.offer.totalCents, currency)}</span> <span className="text-ink-3">· válida {relTime(s.offer.expiresAt)}</span>
              </li>
            )}
            {s.shown?.slice(-4).map((p) => (
              <li key={p.name} className="truncate text-ink-2">
                Visto: {p.name} · {formatMoney(p.price, currency)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {salesEnabled() && (d.orders.length > 0 || d.quotes.length > 0) && (
        <section>
          <h3 className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Pedidos y presupuestos</h3>
          <ul className="mt-2 grid gap-1 text-[12.5px]">
            {d.orders.map((o) => (
              <li key={o.id}>
                <Link href={`/sales/orders/${o.id}`} className="flex justify-between gap-2 hover:underline">
                  <span>
                    {o.number} · {ORDER_STATUS[o.status] ?? o.status}
                  </span>
                  <span className="tabular">{formatMoney(o.total_cents, currency)}</span>
                </Link>
              </li>
            ))}
            {d.quotes.map((q) => (
              <li key={q.id}>
                <Link href={`/sales/quotes/${q.id}`} className="flex justify-between gap-2 text-ink-2 hover:underline">
                  <span>{q.number}</span>
                  <span className="tabular">{formatMoney(q.total_cents, currency)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section>
        <h3 className="text-[12px] font-semibold tracking-wide text-ink-3 uppercase">Notas internas</h3>
        <ActionForm action={addCustomerNote} resetOnSuccess className="mt-2 grid gap-2">
          <input type="hidden" name="customer_id" value={c.customer_id} />
          <Textarea name="body" rows={2} placeholder="Sólo visible para el equipo" aria-label="Nueva nota" />
          <div>
            <SubmitButton size="sm" variant="secondary">
              Añadir nota
            </SubmitButton>
          </div>
        </ActionForm>
        <ul className="mt-3 grid gap-2">
          {d.notes.map((n) => (
            <li key={n.id} className="rounded-md bg-subtle px-2.5 py-2 text-[12.5px]">
              <p className="whitespace-pre-wrap">{n.body}</p>
              <p className="mt-1 text-[11px] text-ink-3">
                {n.full_name ?? n.email ?? "Equipo"} · {relTime(n.created_at)}
              </p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
