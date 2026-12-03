export function supabasePublicConfig(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

/** Acceso de desarrollo sin Supabase. Nunca disponible en producción. */
export function devBypassEmail(): string | null {
  if (process.env.NODE_ENV === "production") return null;
  return process.env.DEV_AUTH_BYPASS_EMAIL || null;
}
