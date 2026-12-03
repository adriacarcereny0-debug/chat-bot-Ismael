"use client";
import { useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { Button, Field, Input, Notice } from "@/components/ui";

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get("next")?.startsWith("/") ? params.get("next")! : "/";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sb = supabaseBrowser();

  if (!sb) return <Notice tone="warn" title="Autenticación no configurada">Define NEXT_PUBLIC_SUPABASE_URL y NEXT_PUBLIC_SUPABASE_ANON_KEY. En desarrollo puedes usar DEV_AUTH_BYPASS_EMAIL.</Notice>;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await sb!.auth.signInWithPassword({ email, password });
    if (error) {
      setError(error.message === "Invalid login credentials" ? "Email o contraseña incorrectos." : error.message);
      setBusy(false);
      return;
    }
    const { data } = await sb!.auth.mfa.getAuthenticatorAssuranceLevel();
    router.replace(data?.nextLevel === "aal2" && data.currentLevel !== "aal2" ? `/login/mfa?next=${encodeURIComponent(next)}` : next);
    router.refresh();
  }

  async function magic() {
    if (!email) return setError("Escribe tu email para recibir el enlace.");
    setBusy(true);
    const { error } = await sb!.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: `${location.origin}/login/callback?next=${encodeURIComponent(next)}` } });
    setBusy(false);
    if (error) setError(error.message);
    else setInfo("Te hemos enviado un enlace de acceso. Revisa tu correo.");
  }

  return (
    <form onSubmit={submit} className="grid gap-3.5">
      <Field label="Email" htmlFor="email">
        <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Contraseña" htmlFor="password">
        <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
      {info && <p role="status" className="text-[12.5px] text-accent">{info}</p>}
      <Button type="submit" variant="primary" disabled={busy} className="mt-1 w-full">
        {busy ? "Entrando…" : "Entrar"}
      </Button>
      <Button variant="ghost" onClick={magic} disabled={busy} className="w-full">
        Enviarme un enlace de acceso
      </Button>
    </form>
  );
}
