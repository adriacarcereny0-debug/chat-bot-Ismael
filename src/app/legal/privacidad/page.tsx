export const metadata = { title: "Política de privacidad" };

/**
 * Política de privacidad pública del asistente de WhatsApp (Meta la exige para publicar la app).
 * Revisar con la tienda antes de producción: responsable, contacto y plazos.
 */
export default function PrivacyPage() {
  return (
    <main className="mx-auto grid max-w-2xl gap-4 px-5 py-10 text-[14px] leading-relaxed text-ink-2">
      <h1 className="text-[22px] font-semibold text-ink">Política de privacidad del asistente de WhatsApp</h1>
      <p>
        Este servicio es un asistente virtual (inteligencia artificial) que responde por WhatsApp en nombre de la tienda con la que hablas. La tienda es la
        responsable de tus datos; este servicio los trata por su cuenta.
      </p>
      <h2 className="text-[16px] font-semibold text-ink">Qué datos tratamos</h2>
      <ul className="list-disc pl-5">
        <li>Tu número de teléfono y el nombre de tu perfil de WhatsApp.</li>
        <li>Los mensajes, notas de voz, fotos y documentos que envías en la conversación.</li>
        <li>Los datos que nos des para atenderte (por ejemplo, lo que buscas o tu código postal).</li>
      </ul>
      <h2 className="text-[16px] font-semibold text-ink">Para qué</h2>
      <p>
        Para responder a tus consultas sobre productos y la tienda y, cuando lo pidas o haga falta, pasar la conversación a una persona del equipo. La base
        legal es tu solicitud de información y el interés de la tienda en atenderte. No usamos tus datos para publicidad ni los vendemos.
      </p>
      <h2 className="text-[16px] font-semibold text-ink">Con quién se comparten</h2>
      <p>
        Solo con los proveedores necesarios para prestar el servicio: Meta (WhatsApp), Vercel y Neon (alojamiento y base de datos, en la Unión Europea) y el
        proveedor de inteligencia artificial que use la tienda (Anthropic u OpenAI), que procesa los mensajes para generar las respuestas.
      </p>
      <h2 className="text-[16px] font-semibold text-ink">Cuánto tiempo</h2>
      <p>Las conversaciones se borran automáticamente pasado el plazo de conservación fijado por la tienda (por defecto, 2 años).</p>
      <h2 className="text-[16px] font-semibold text-ink">Tus derechos</h2>
      <p>
        Puedes pedir el acceso, la corrección o el borrado de tus datos escribiéndolo en la misma conversación de WhatsApp: una persona de la tienda lo
        gestionará. Si escribes «baja», dejarás de recibir mensajes automáticos. También puedes reclamar ante la Agencia Española de Protección de Datos
        (aepd.es).
      </p>
    </main>
  );
}
