export const metadata = { title: "Pago completado" };

export default async function PagoOk({ searchParams }: { searchParams: Promise<{ o?: string }> }) {
  const { o } = await searchParams;
  const order = o && /^[A-Z]-\d{4}-\d{5}$/.test(o) ? o : null;
  return (
    <>
      <p className="mx-auto mb-4 grid size-10 place-items-center rounded-full bg-accent-soft text-accent" aria-hidden>✓</p>
      <h1 className="text-[17px] font-semibold">Pago completado</h1>
      <p className="mt-2 text-[13.5px] text-ink-2">Gracias. {order ? `Tu pedido ${order} queda` : "Tu pedido queda"} registrado; en unos instantes recibirás la confirmación por WhatsApp. Ya puedes cerrar esta ventana.</p>
    </>
  );
}
