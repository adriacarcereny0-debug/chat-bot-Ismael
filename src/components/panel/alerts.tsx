"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Alertas de escritorio para traspasos urgentes y avisos de alta prioridad.
 * Sólo usa la API Notification del navegador si el usuario lo autoriza.
 */
export function DesktopAlerts() {
  const [perm, setPerm] = useState<NotificationPermission | "unsupported">("default");
  const since = useRef(new Date().toISOString());
  useEffect(() => {
    // Sincroniza con una API del navegador que no existe en el servidor
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!("Notification" in window)) return setPerm("unsupported");
    setPerm(Notification.permission);
    const tick = async () => {
      if (Notification.permission !== "granted") return;
      try {
        const r = await fetch(`/api/notifications/latest?since=${encodeURIComponent(since.current)}`, { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as { items: { id: string; title: string; body: string | null; link: string | null }[]; now: string };
        since.current = j.now ?? since.current;
        for (const n of j.items) {
          const notif = new Notification(n.title, { body: n.body ?? undefined, tag: n.id });
          notif.onclick = () => {
            window.focus();
            if (n.link) window.location.href = n.link;
          };
        }
      } catch {
        /* red caída: se reintenta en el siguiente ciclo */
      }
    };
    const t = setInterval(tick, 15_000);
    return () => clearInterval(t);
  }, []);
  if (perm !== "default") return null;
  return (
    <button type="button" onClick={async () => setPerm(await Notification.requestPermission())} className="rounded-md px-2 py-1.5 text-left text-[12px] text-ink-2 hover:bg-subtle hover:text-ink">
      Activar alertas de escritorio
    </button>
  );
}
