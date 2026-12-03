"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { bool, runAction, str } from "./run";
import type { ActionState } from "./types";

export async function markNotifications(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("viewer", async (ctx) => {
    const id = str(fd, "id");
    if (id) await db()`update notifications set read_at = now() where id = ${z.string().uuid().parse(id)} and org_id = ${ctx.orgId} and (user_id is null or user_id = ${ctx.user.id})`;
    else await db()`update notifications set read_at = now() where org_id = ${ctx.orgId} and read_at is null and (user_id is null or user_id = ${ctx.user.id})`;
    revalidatePath("/notifications");
    return id ? "Marcado como leído" : "Todo marcado como leído";
  });
}

export async function setNotifyPreference(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("viewer", async (ctx) => {
    await db()`update memberships set notify_handoffs = ${bool(fd, "notify_handoffs")} where org_id = ${ctx.orgId} and user_id = ${ctx.user.id}`;
    return "Preferencia guardada";
  });
}
