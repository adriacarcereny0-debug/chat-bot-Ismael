import { del, get, issueSignedToken, presignUrl, put } from "@vercel/blob";
import { env } from "./env";

/**
 * Almacenamiento de archivos en Vercel Blob (almacén privado).
 * Cada «bucket» es un prefijo de ruta dentro del mismo almacén: `<bucket>/<orgId>/...`.
 * Los archivos nunca son públicos: se sirven con URLs firmadas de corta duración.
 */
export type Bucket = "product-media" | "chat-media" | "kb-files" | "exports";

export function storageConfigured(): boolean {
  return !!env().BLOB_READ_WRITE_TOKEN;
}

const key = (bucket: Bucket, path: string) => `${bucket}/${path.replace(/^\/+/, "")}`;
const token = () => env().BLOB_READ_WRITE_TOKEN;

export async function uploadObject(bucket: Bucket, path: string, data: Buffer, contentType: string): Promise<string | null> {
  if (!storageConfigured()) return null;
  try {
    await put(key(bucket, path), data, { access: "private", contentType, allowOverwrite: true, addRandomSuffix: false, token: token() });
  } catch (e) {
    throw new Error(`Error subiendo el archivo: ${(e as Error).message}`);
  }
  return path;
}

/** URL firmada de lectura, válida `expiresIn` segundos (la usan Meta y el navegador). */
export async function signedUrl(bucket: Bucket, path: string, expiresIn = 3600): Promise<string | null> {
  if (!storageConfigured()) return null;
  const pathname = key(bucket, path);
  const validUntil = Date.now() + expiresIn * 1000;
  const signed = await issueSignedToken({ pathname, operations: ["get"], validUntil, token: token() });
  const { presignedUrl } = await presignUrl(signed, { operation: "get", pathname, validUntil, access: "private" });
  return presignedUrl;
}

export async function downloadObject(bucket: Bucket, path: string): Promise<Buffer | null> {
  if (!storageConfigured()) return null;
  const r = await get(key(bucket, path), { access: "private", useCache: false, token: token() });
  if (!r || r.statusCode !== 200) return null;
  return Buffer.from(await new Response(r.stream).arrayBuffer());
}

export async function removeObjects(bucket: Bucket, paths: string[]): Promise<void> {
  if (!storageConfigured() || !paths.length) return;
  await del(paths.map((p) => key(bucket, p)), { token: token() });
}
