import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "./env";

let client: SupabaseClient | null | undefined;

/** Cliente de Supabase con service role (sólo servidor). null si no está configurado. */
export function supabaseAdmin(): SupabaseClient | null {
  if (client !== undefined) return client;
  const e = env();
  client = e.NEXT_PUBLIC_SUPABASE_URL && e.SUPABASE_SERVICE_ROLE_KEY ? createClient(e.NEXT_PUBLIC_SUPABASE_URL, e.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } }) : null;
  return client;
}

export type Bucket = "product-media" | "chat-media" | "kb-files" | "exports";

export async function uploadObject(bucket: Bucket, path: string, data: Buffer, contentType: string): Promise<string | null> {
  const sb = supabaseAdmin();
  if (!sb) return null;
  const { error } = await sb.storage.from(bucket).upload(path, data, { contentType, upsert: true });
  if (error) throw new Error(`Error subiendo a Storage: ${error.message}`);
  return path;
}

export async function signedUrl(bucket: Bucket, path: string, expiresIn = 3600): Promise<string | null> {
  const sb = supabaseAdmin();
  if (!sb) return null;
  const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, expiresIn);
  if (error) throw new Error(`Error firmando URL: ${error.message}`);
  return data.signedUrl;
}

export async function downloadObject(bucket: Bucket, path: string): Promise<Buffer | null> {
  const sb = supabaseAdmin();
  if (!sb) return null;
  const { data, error } = await sb.storage.from(bucket).download(path);
  if (error) throw new Error(error.message);
  return Buffer.from(await data.arrayBuffer());
}

export async function removeObjects(bucket: Bucket, paths: string[]): Promise<void> {
  const sb = supabaseAdmin();
  if (!sb || !paths.length) return;
  await sb.storage.from(bucket).remove(paths);
}
