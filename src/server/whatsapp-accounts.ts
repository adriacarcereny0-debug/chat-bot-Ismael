import { db, type DbLike } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { WhatsAppClient } from "@/whatsapp/client";

export interface AccountRow {
  id: string;
  org_id: string;
  waba_id: string;
  phone_number_id: string;
  access_token_enc: string;
  status: string;
  coexistence: boolean;
}

let fetchOverride: typeof fetch | null = null;
/** Permite inyectar un fetch (pruebas contra un servidor Graph simulado). */
export function setWhatsAppFetch(f: typeof fetch | null) {
  fetchOverride = f;
}

export function clientFor(acc: AccountRow): WhatsAppClient {
  return new WhatsAppClient({ phoneNumberId: acc.phone_number_id, accessToken: decrypt(acc.access_token_enc), wabaId: acc.waba_id }, fetchOverride ?? fetch);
}

export async function accountByPhoneNumberId(phoneNumberId: string, sql: DbLike = db()): Promise<AccountRow | null> {
  const [a] = await sql`select * from whatsapp_accounts where phone_number_id = ${phoneNumberId}`;
  return (a as unknown as AccountRow) ?? null;
}

export async function accountById(id: string, sql: DbLike = db()): Promise<AccountRow | null> {
  const [a] = await sql`select * from whatsapp_accounts where id = ${id}`;
  return (a as unknown as AccountRow) ?? null;
}
