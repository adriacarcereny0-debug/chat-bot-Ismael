export const metadata = { title: "Pago no completado" };

export default async function PagoCancelado({ searchParams }: { searchParams: Promise<{ o?: string }> }) {
  const { o } = await searchParams;
  const order = o && /^[A-Z]-\d{4}-\d{5}$/.test(o) ? o : null;
  return (
    <>
      <h1 className="text-[17px] font-semibold">Pago no completado</h1>
      <p className="mt-2 text-[13.5px] text-ink-2">No se ha realizado ningún cargo{order ? ` para el pedido ${order}` : ""}. Puedes volver a abrir el enlace que te enviamos por WhatsApp mientras siga vigente o escribirnos si necesitas ayuda.</p>
    </>
  );
}
