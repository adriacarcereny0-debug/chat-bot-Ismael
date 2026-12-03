import "server-only";
import { ZodError } from "zod";
import { logger } from "@/lib/logger";
import { AuthError, requireAction, type OrgContext, type Role } from "@/server/auth";
import type { ActionState } from "./types";

export class UserError extends Error {}

/** Envuelve una acción de servidor: autoriza, valida y traduce errores a mensajes claros. */
export async function runAction(min: Role, fn: (ctx: OrgContext) => Promise<string | Partial<ActionState> | void>): Promise<ActionState> {
  try {
    const ctx = await requireAction(min);
    const r = await fn(ctx);
    if (typeof r === "string") return { ok: true, message: r, at: Date.now() };
    return { ok: true, message: "Guardado", ...(r ?? {}), at: Date.now() };
  } catch (e) {
    if (e instanceof AuthError || e instanceof UserError) return { ok: false, error: e.message, at: Date.now() };
    if (e instanceof ZodError) return { ok: false, error: e.issues.map((i) => `${i.path.join(".") || "dato"}: ${i.message}`).slice(0, 4).join(" · "), at: Date.now() };
    if (e && typeof e === "object" && "digest" in e) throw e; // redirect()/notFound()
    logger.error({ err: e }, "Error en acción del panel");
    return { ok: false, error: "No se pudo completar la operación. Inténtalo de nuevo.", at: Date.now() };
  }
}

export function str(fd: FormData, k: string): string {
  return String(fd.get(k) ?? "").trim();
}
export function optStr(fd: FormData, k: string): string | null {
  const v = str(fd, k);
  return v === "" ? null : v;
}
export function num(fd: FormData, k: string): number | null {
  const v = str(fd, k).replace(",", ".");
  if (v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UserError(`Valor numérico no válido en «${k}»`);
  return n;
}
export function eurToCents(fd: FormData, k: string): number | null {
  const n = num(fd, k);
  return n === null ? null : Math.round(n * 100);
}
export function bool(fd: FormData, k: string): boolean {
  const v = fd.get(k);
  return v === "on" || v === "true" || v === "1";
}
export function list(fd: FormData, k: string): string[] {
  return str(fd, k).split(/[,|\n]/).map((s) => s.trim()).filter(Boolean);
}
