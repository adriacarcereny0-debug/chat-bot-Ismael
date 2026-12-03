import { db, type DbLike } from "@/lib/db";
import { findZone, normalizePostalCode, type ShippingZone } from "./shipping";

export async function loadZones(orgId: string, sql: DbLike = db()): Promise<ShippingZone[]> {
  const rows = await sql`select * from shipping_zones where org_id = ${orgId} and active order by sort`;
  return rows as unknown as ShippingZone[];
}

export interface AvailableSlot {
  id: string;
  date: string;
  start: string;
  end: string;
  remaining: number;
}

/**
 * Franjas de entrega con disponibilidad VERIFICADA (capacidad libre en BD),
 * respetando el plazo mínimo de la zona y del producto.
 */
export async function availableSlots(
  orgId: string,
  postalCode: string,
  opts: { minLeadDays?: number; limit?: number } = {},
  sql: DbLike = db(),
): Promise<{ zone: ShippingZone | null; slots: AvailableSlot[] }> {
  const cp = normalizePostalCode(postalCode);
  if (!cp) return { zone: null, slots: [] };
  const zone = findZone(cp, await loadZones(orgId, sql));
  if (!zone) return { zone: null, slots: [] };
  const lead = Math.max(zone.lead_days_min, opts.minLeadDays ?? 0);
  const rows = await sql`
    select id, to_char(date, 'YYYY-MM-DD') as date, to_char(start_time, 'HH24:MI') as start, to_char(end_time, 'HH24:MI') as "end",
           capacity - booked as remaining
    from delivery_slots
    where org_id = ${orgId} and (zone_id = ${zone.id} or zone_id is null) and booked < capacity
      and date >= current_date + ${lead}::int
    order by date, start_time limit ${opts.limit ?? 6}`;
  return { zone, slots: rows as unknown as AvailableSlot[] };
}

export async function bookSlot(orgId: string, slotId: string, sql: DbLike = db()): Promise<boolean> {
  const [r] = await sql`select public.book_delivery_slot(${orgId}, ${slotId}) as ok`;
  return !!r?.ok;
}

export async function releaseSlot(orgId: string, slotId: string, sql: DbLike = db()): Promise<void> {
  await sql`update delivery_slots set booked = greatest(booked - 1, 0) where id = ${slotId} and org_id = ${orgId}`;
}
