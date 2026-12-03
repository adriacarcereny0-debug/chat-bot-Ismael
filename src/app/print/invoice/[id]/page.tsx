import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { requirePage } from "@/server/auth";
import { formatMoney } from "@/lib/format";
import { PrintButton } from "./print-button";

export const metadata = { title: "Factura" };

type Item = { name: string; reference: string | null; quantity: number; unit_price_cents: number; discount_cents: number; total_cents: number };

/** Factura imprimible. Los datos quedan congelados en el momento de la emisión (invoices.data). */
export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await requirePage("viewer");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [inv] = await db()`select i.*, o.number as order_number, o.delivery_address, cu.name, cu.profile_name, cu.wa_id, cu.email,
      org.name as org_name, org.legal_name, org.tax_id, org.address as org_address, org.currency
    from invoices i join orders o on o.id = i.order_id join customers cu on cu.id = o.customer_id join organizations org on org.id = i.org_id
    where i.id = ${id} and i.org_id = ${ctx.orgId}`;
  if (!inv) notFound();
  const data = inv.data as { items: Item[]; shipping_cents: number; assembly_cents: number; discount_cents: number };
  const m = (c: number) => formatMoney(c, inv.currency);
  const rate = Number(inv.tax_rate);
  const base = Math.round(inv.total_cents / (1 + rate / 100));
  const addr = (inv.delivery_address ?? {}) as Record<string, string>;
  return (
    <main className="mx-auto max-w-3xl bg-surface px-10 py-12 text-[13px] text-ink print:p-0">
      <div className="mb-10 flex items-start justify-between gap-6">
        <div>
          <p className="text-[15px] font-semibold">{inv.legal_name ?? inv.org_name}</p>
          {inv.tax_id && <p className="text-ink-2">NIF {inv.tax_id}</p>}
          {inv.org_address && <p className="whitespace-pre-line text-ink-2">{inv.org_address}</p>}
        </div>
        <div className="text-right">
          <p className="text-[20px] font-semibold tracking-[-0.02em]">Factura</p>
          <p className="tabular">{inv.number}</p>
          <p className="text-ink-2">{new Date(inv.issued_at).toLocaleDateString("es-ES")}</p>
          <p className="text-ink-3">Pedido {inv.order_number}</p>
        </div>
      </div>
      {!inv.legal_name || !inv.tax_id ? <p className="mb-6 rounded border border-warn/30 bg-warn-soft px-3 py-2 print:hidden">Faltan la razón social o el NIF de la empresa (Ajustes → General). Sin ellos esta factura no es válida fiscalmente.</p> : null}
      <div className="mb-8">
        <p className="text-[12px] text-ink-3">Cliente</p>
        <p className="font-medium">{addr.recipientName || inv.name || inv.profile_name || `+${inv.wa_id}`}</p>
        {addr.line1 && <p className="text-ink-2">{addr.line1}{addr.line2 ? `, ${addr.line2}` : ""} · {addr.postalCode} {addr.city}</p>}
        {inv.email && <p className="text-ink-2">{inv.email}</p>}
      </div>
      <table className="w-full border-collapse">
        <thead>
          <tr className="border-b border-line-strong text-left text-[12px] text-ink-2"><th className="py-2 font-medium">Concepto</th><th className="py-2 text-right font-medium">Cant.</th><th className="py-2 text-right font-medium">Precio</th><th className="py-2 text-right font-medium">Importe</th></tr>
        </thead>
        <tbody>
          {data.items.map((i, n) => (
            <tr key={n} className="border-b border-line"><td className="py-2">{i.name}{i.reference && <span className="text-ink-3"> · {i.reference}</span>}</td><td className="py-2 text-right tabular">{i.quantity}</td><td className="py-2 text-right tabular">{m(i.unit_price_cents)}</td><td className="py-2 text-right tabular">{m(i.total_cents)}</td></tr>
          ))}
          {data.shipping_cents > 0 && <tr className="border-b border-line"><td className="py-2" colSpan={3}>Transporte</td><td className="py-2 text-right tabular">{m(data.shipping_cents)}</td></tr>}
          {data.assembly_cents > 0 && <tr className="border-b border-line"><td className="py-2" colSpan={3}>Montaje</td><td className="py-2 text-right tabular">{m(data.assembly_cents)}</td></tr>}
        </tbody>
      </table>
      <dl className="mt-6 ml-auto grid w-64 grid-cols-2 gap-y-1">
        {data.discount_cents > 0 && <><dt className="text-ink-2">Descuento aplicado</dt><dd className="text-right tabular">−{m(data.discount_cents)}</dd></>}
        <dt className="text-ink-2">Base imponible</dt><dd className="text-right tabular">{m(base)}</dd>
        <dt className="text-ink-2">IVA {rate}%</dt><dd className="text-right tabular">{m(inv.total_cents - base)}</dd>
        <dt className="font-semibold">Total</dt><dd className="text-right font-semibold tabular">{m(inv.total_cents)}</dd>
      </dl>
      <div className="mt-12 print:hidden"><PrintButton /></div>
    </main>
  );
}
