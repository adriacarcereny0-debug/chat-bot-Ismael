"use client";
import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { Button, Field, Input, Notice } from "@/components/ui";

export function SignupForm({ next = "/onboarding" }: { next?: string }) {
  const sb = supabaseBrowser();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [state, setState] = useState<{ error?: string; sent?: boolean }>({});
  const [busy, setBusy] = useState(false);
  if (!sb) return <Notice tone="warn">El registro requiere Supabase Auth configurado.</Notice>;
  if (state.sent) return <Notice tone="accent" title="Revisa tu correo">Te hemos enviado un enlace para confirmar la cuenta. Después podrás configurar tu tienda.</Notice>;
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (password.length < 10) return setState({ error: "La contraseña debe tener al menos 10 caracteres." });
    setBusy(true);
    const { error } = await sb!.auth.signUp({ email, password, options: { emailRedirectTo: `${location.origin}/login/callback?next=${encodeURIComponent(next)}` } });
    setBusy(false);
    setState(error ? { error: error.message } : { sent: true });
  }
  return (
    <form onSubmit={submit} className="grid gap-3.5">
      <Field label="Email de trabajo" htmlFor="email">
        <Input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Contraseña" hint="Mínimo 10 caracteres." htmlFor="password">
        <Input id="password" type="password" required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      {state.error && <p role="alert" className="text-[12.5px] text-danger">{state.error}</p>}
      <Button type="submit" variant="primary" disabled={busy} className="mt-1 w-full">
        {busy ? "Creando…" : "Crear cuenta"}
      </Button>
    </form>
  );
}
