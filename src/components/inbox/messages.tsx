import clsx from "clsx";
import { Check, CheckCheck, Clock, FileText, AlertCircle, Bot, Smartphone, Zap, User } from "lucide-react";
import { dateTime } from "@/lib/format";
import { ApproveReply } from "./approve-reply";

type Msg = {
  id: string;
  direction: "in" | "out";
  sender: string;
  type: string;
  body: string | null;
  media: Record<string, unknown> | null;
  transcript: string | null;
  status: string;
  error: string | null;
  ai_meta: Record<string, unknown> | null;
  created_at: Date;
  author_name: string | null;
};

const SENDER: Record<string, { label: string; Icon: typeof Bot }> = {
  ai: { label: "Asistente IA", Icon: Bot },
  agent: { label: "Equipo", Icon: User },
  phone_app: { label: "App del móvil", Icon: Smartphone },
  automation: { label: "Automatización", Icon: Zap },
  system: { label: "Sistema", Icon: Zap },
};

function StatusIcon({ s }: { s: string }) {
  if (s === "queued" || s === "sending") return <Clock className="size-3" aria-label="En cola" />;
  if (s === "sent") return <Check className="size-3" aria-label="Enviado" />;
  if (s === "delivered") return <CheckCheck className="size-3" aria-label="Entregado" />;
  if (s === "read") return <CheckCheck className="size-3 text-info" aria-label="Leído" />;
  if (s === "failed") return <AlertCircle className="size-3 text-danger" aria-label="Error" />;
  return null;
}

function dayLabel(d: Date, tz: string) {
  return new Date(d).toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", timeZone: tz });
}

export function MessageList({ messages, tz, canTeach = false }: { messages: Msg[]; tz: string; canTeach?: boolean }) {
  const days = messages.map((m) => dayLabel(m.created_at, tz));
  return (
    <ol className="mx-auto grid max-w-3xl gap-1.5">
      {messages.map((m, i) => {
        const day = days[i];
        const showDay = i === 0 || day !== days[i - 1];
        const out = m.direction === "out";
        const sender = SENDER[m.sender];
        const tools = (m.ai_meta?.tools as { name: string }[] | undefined)?.map((t) => t.name);
        return (
          <li key={m.id} className="contents">
            {showDay && <p className="my-3 text-center text-[11.5px] text-ink-3 first-letter:uppercase">{day}</p>}
            <div className={clsx("flex", out ? "justify-end" : "justify-start")}>
              <div
                className={clsx(
                  "max-w-[85%] rounded-lg border px-3 py-2 text-[13.5px] leading-relaxed md:max-w-[70%]",
                  out ? "border-accent/15 bg-bubble-out" : "border-line bg-bubble-in",
                  m.status === "failed" && "border-danger/40",
                )}
              >
                {out && sender && (
                  <p className="mb-0.5 flex items-center gap-1 text-[11px] font-medium text-ink-2">
                    <sender.Icon className="size-3" aria-hidden />
                    {m.sender === "agent" && m.author_name ? m.author_name : sender.label}
                    {Boolean(m.ai_meta?.approved_by) && <span className="font-normal text-ink-3">· aprobado</span>}
                  </p>
                )}
                <Media m={m} />
                {m.type === "template" && <p className="mb-0.5 text-[11px] text-ink-3">Plantilla</p>}
                {m.body && <p className="break-words whitespace-pre-wrap">{m.body}</p>}
                {m.transcript && (
                  <p className="mt-1 border-l-2 border-line-strong pl-2 text-[12.5px] text-ink-2">
                    <span className="text-ink-3">{m.type === "audio" ? "Transcripción: " : "Descripción: "}</span>
                    {m.transcript}
                  </p>
                )}
                {m.status === "failed" && m.error && <p className="mt-1 text-[12px] text-danger">No entregado: {m.error}</p>}
                <p className="mt-1 flex items-center justify-end gap-1 text-[10.5px] text-ink-3" title={dateTime(m.created_at, tz)}>
                  {tools?.length ? <span className="mr-auto truncate" title={tools.join(", ")}>{tools.length} consulta(s) al sistema</span> : null}
                  {canTeach && m.sender === "agent" && m.type === "text" && m.body && m.status !== "failed" && <ApproveReply messageId={m.id} />}
                  {new Date(m.created_at).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit", timeZone: tz })}
                  {out && <StatusIcon s={m.status} />}
                </p>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Media({ m }: { m: Msg }) {
  if (!m.media || m.type === "template" || m.type === "text") return null;
  const src = `/api/media/${m.id}`;
  const status = m.media.status as string | undefined;
  if (m.type === "image" || m.type === "sticker") {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="mb-1 block">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt={m.transcript ?? "Imagen"} loading="lazy" className="max-h-64 rounded-md bg-subtle object-contain" />
      </a>
    );
  }
  if (m.type === "audio") {
    return (
      <div className="mb-1">
        <audio controls preload="none" src={src} className="h-9 w-64 max-w-full" />
        {status === "pending" && <p className="text-[11.5px] text-ink-3">Transcribiendo…</p>}
        {status === "failed" && <p className="text-[11.5px] text-warn">No se pudo transcribir</p>}
      </div>
    );
  }
  if (m.type === "video") return <video controls preload="none" src={src} className="mb-1 max-h-64 rounded-md" />;
  if (m.type === "document") {
    return (
      <a href={src} target="_blank" rel="noreferrer" className="mb-1 flex items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5 text-[12.5px] hover:bg-subtle">
        <FileText className="size-4 text-ink-3" />
        <span className="truncate">{(m.media.filename as string) ?? "Documento"}</span>
      </a>
    );
  }
  if (m.type === "location") {
    const loc = m.media as { latitude?: number; longitude?: number; name?: string };
    return (
      <a href={`https://www.openstreetmap.org/?mlat=${loc.latitude}&mlon=${loc.longitude}#map=17/${loc.latitude}/${loc.longitude}`} target="_blank" rel="noreferrer" className="mb-1 block text-[12.5px] text-info underline">
        Ubicación {loc.name ?? ""}
      </a>
    );
  }
  return null;
}
