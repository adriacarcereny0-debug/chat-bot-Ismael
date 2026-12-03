"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";
import { audit } from "@/server/audit";
import { bool, eurToCents, num, optStr, runAction, str, UserError } from "./run";
import type { ActionState } from "./types";

const uuid = z.string().uuid();
const CP_PATTERN = /^(\d{2,5}|\d{5}-\d{5})$/;

export async function saveZone(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const codes = str(fd, "postal_codes").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!codes.length) throw new UserError("Indica al menos un código postal, prefijo o rango.");
    const bad = codes.find((c) => !CP_PATTERN.test(c));
    if (bad) throw new UserError(`«${bad}» no es válido. Usa prefijos (28, 280), códigos (28013) o rangos (28001-28080).`);
    for (const r of codes.filter((c) => c.includes("-"))) {
      const [a, b] = r.split("-");
      if (a > b) throw new UserError(`Rango invertido: ${r}`);
    }
    const cents = (k: string) => {
      const v = eurToCents(fd, k);
      if (v !== null && v < 0) throw new UserError("Los importes no pueden ser negativos.");
      return v;
    };
    const leadMin = z.number().int().min(0).max(120).parse(num(fd, "lead_days_min") ?? 3);
    const leadMax = z.number().int().min(leadMin, "El plazo máximo debe ser ≥ al mínimo").max(180).parse(num(fd, "lead_days_max") ?? leadMin);
    const v = {
      name: z.string().min(2).max(80).parse(str(fd, "name")),
      base: cents("base_cost") ?? 0,
      extra: cents("per_extra_item") ?? 0,
      free: cents("free_above"),
      up: cents("upstairs_cost") ?? 0,
      floor: cents("per_floor_no_elevator") ?? 0,
      maxFloors: num(fd, "max_floors_no_elevator"),
      assembly: cents("assembly_base") ?? 0,
    };
    const sql = db();
    const id = optStr(fd, "id");
    if (id) {
      const r = await sql`update shipping_zones set name = ${v.name}, postal_codes = ${codes}, base_cost_cents = ${v.base}, per_extra_item_cents = ${v.extra},
        free_above_cents = ${v.free}, upstairs_cost_cents = ${v.up}, per_floor_no_elevator_cents = ${v.floor}, max_floors_no_elevator = ${v.maxFloors},
        assembly_base_cents = ${v.assembly}, lead_days_min = ${leadMin}, lead_days_max = ${leadMax}, active = ${bool(fd, "active")}
        where id = ${uuid.parse(id)} and org_id = ${ctx.orgId} returning id`;
      if (!r.length) throw new UserError("Zona no encontrada.");
    } else {
      await sql`insert into shipping_zones(org_id, name, postal_codes, base_cost_cents, per_extra_item_cents, free_above_cents, upstairs_cost_cents,
          per_floor_no_elevator_cents, max_floors_no_elevator, assembly_base_cents, lead_days_min, lead_days_max, active, sort)
        values (${ctx.orgId}, ${v.name}, ${codes}, ${v.base}, ${v.extra}, ${v.free}, ${v.up}, ${v.floor}, ${v.maxFloors}, ${v.assembly}, ${leadMin}, ${leadMax}, true,
          (select coalesce(max(sort), 0) + 1 from shipping_zones where org_id = ${ctx.orgId}))`;
    }
    await audit({ orgId: ctx.orgId, actorType: "user", actorId: ctx.user.id, action: "shipping_zone.saved", entity: "shipping_zone", entityId: id ?? undefined, data: { name: v.name } });
    revalidatePath("/logistics");
    return "Zona guardada. Los nuevos presupuestos usan ya estas tarifas.";
  });
}

export async function deleteZone(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const id = uuid.parse(str(fd, "id"));
    const [{ n }] = await db()`select count(*)::int as n from delivery_slots where zone_id = ${id} and booked > 0 and date >= current_date`;
    if (n > 0) throw new UserError(`La zona tiene ${n} franjas con entregas reservadas. Desactívala en lugar de eliminarla.`);
    await db()`delete from shipping_zones where id = ${id} and org_id = ${ctx.orgId}`;
    revalidatePath("/logistics");
    return "Zona eliminada";
  });
}

const DOW = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export async function generateSlots(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const from = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inicial no válida").parse(str(fd, "from"));
    const to = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha final no válida").parse(str(fd, "to"));
    const start = new Date(`${from}T12:00:00Z`);
    const end = new Date(`${to}T12:00:00Z`);
    if (end < start) throw new UserError("La fecha final es anterior a la inicial.");
    if ((end.getTime() - start.getTime()) / 86400000 > 120) throw new UserError("Como máximo 120 días por tanda.");
    const days = fd.getAll("days").map(String);
    if (!days.length) throw new UserError("Elige los días de reparto.");
    const windows = str(fd, "windows").split(/[,;\n]+/).map((w) => w.trim()).filter(Boolean).map((w) => {
      const [a, b] = w.split(/[-–]/).map((x) => x.trim().padStart(5, "0"));
      if (!/^\d{2}:\d{2}$/.test(a ?? "") || !/^\d{2}:\d{2}$/.test(b ?? "") || a >= b) throw new UserError(`Franja no válida: «${w}». Formato 09:00-14:00.`);
      return [a, b];
    });
    if (!windows.length) throw new UserError("Indica al menos una franja horaria.");
    const capacity = z.number().int().min(1).max(200).parse(num(fd, "capacity"));
    const zoneId = optStr(fd, "zone_id");
    if (zoneId) {
      const [z0] = await db()`select 1 from shipping_zones where id = ${uuid.parse(zoneId)} and org_id = ${ctx.orgId}`;
      if (!z0) throw new UserError("Zona no válida.");
    }
    const sql = db();
    let created = 0;
    let skipped = 0;
    for (let d = new Date(start); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
      if (!days.includes(DOW[d.getUTCDay()])) continue;
      const date = d.toISOString().slice(0, 10);
      for (const [a, b] of windows) {
        const r = await sql`insert into delivery_slots(org_id, zone_id, date, start_time, end_time, capacity)
          select ${ctx.orgId}, ${zoneId}, ${date}, ${a}, ${b}, ${capacity}
          where not exists (select 1 from delivery_slots where org_id = ${ctx.orgId} and zone_id is not distinct from ${zoneId} and date = ${date} and start_time = ${a} and end_time = ${b})
          returning id`;
        if (r.length) created++;
        else skipped++;
      }
    }
    revalidatePath("/logistics/slots");
    return `${created} franjas creadas${skipped ? ` · ${skipped} ya existían` : ""}`;
  });
}

export async function slotOp(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction("manager", async (ctx) => {
    const sql = db();
    const id = uuid.parse(str(fd, "id"));
    const [s] = await sql`select * from delivery_slots where id = ${id} and org_id = ${ctx.orgId}`;
    if (!s) throw new UserError("Franja no encontrada.");
    if (str(fd, "op") === "delete") {
      if (s.booked > 0) throw new UserError("Tiene entregas reservadas: reduce la capacidad a lo reservado en lugar de borrarla.");
      await sql`delete from delivery_slots where id = ${id}`;
    } else {
      const cap = z.number().int().min(0).max(200).parse(num(fd, "capacity"));
      if (cap < s.booked) throw new UserError(`Ya hay ${s.booked} entregas reservadas: la capacidad no puede ser menor.`);
      await sql`update delivery_slots set capacity = ${cap} where id = ${id}`;
    }
    revalidatePath("/logistics/slots");
    return "Actualizado";
  });
}
