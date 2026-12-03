"use client";
import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase/browser";

/**
 * Mantiene la vista actualizada: Supabase Realtime (con RLS) cuando está configurado
 * y, como respaldo, sondeo periódico mientras la pestaña está visible.
 */
export function LiveRefresh({ orgId, tables, conversationId, pollMs = 8000 }: { orgId: string; tables: string[]; conversationId?: string; pollMs?: number }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tableKey = tables.join(",");
  useEffect(() => {
    const refresh = () => {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => router.refresh(), 250);
    };
    const sb = supabaseBrowser();
    let realtimeOk = false;
    const channel = sb?.channel(`live:${orgId}:${conversationId ?? "all"}`);
    if (channel) {
      for (const table of tableKey.split(",")) {
        channel.on("postgres_changes", { event: "*", schema: "public", table, filter: table === "messages" && conversationId ? `conversation_id=eq.${conversationId}` : `org_id=eq.${orgId}` }, refresh);
      }
      channel.subscribe((status) => {
        realtimeOk = status === "SUBSCRIBED";
      });
    }
    const poll = setInterval(() => {
      if (document.visibilityState === "visible" && !realtimeOk) router.refresh();
    }, realtimeOk ? pollMs * 4 : pollMs);
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
      if (channel) sb?.removeChannel(channel);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [orgId, conversationId, tableKey, router, pollMs]);
  return null;
}
