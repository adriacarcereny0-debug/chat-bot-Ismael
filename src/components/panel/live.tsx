"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Mantiene la vista actualizada con sondeo periódico mientras la pestaña está visible
 * y al volver a ella. (Los datos se leen siempre en el servidor, filtrados por empresa.)
 */
export function LiveRefresh({ pollMs = 5000 }: { orgId?: string; tables?: string[]; conversationId?: string; pollMs?: number }) {
  const router = useRouter();
  useEffect(() => {
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, pollMs);
    const onFocus = () => router.refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(poll);
      window.removeEventListener("focus", onFocus);
    };
  }, [router, pollMs]);
  return null;
}
