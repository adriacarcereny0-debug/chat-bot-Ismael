"use client";
import { useActionState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { signIn, type AuthState } from "@/server/actions/auth";
import { Button, Field, Input } from "@/components/ui";

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get("next")?.startsWith("/") ? params.get("next")! : "/";
  const [state, action, pending] = useActionState(signIn, {} as AuthState);
  useEffect(() => {
    if (state.redirect) {
      router.replace(state.redirect);
      router.refresh();
    }
  }, [state, router]);
  return (
    <form action={action} className="grid gap-3.5">
      <input type="hidden" name="next" value={next} />
      <Field label="Email" htmlFor="email">
        <Input id="email" name="email" type="email" defaultValue={state.email} autoComplete="email" required />
      </Field>
      <Field label="Contraseña" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      {state.error && <p role="alert" className="text-[12.5px] text-danger">{state.error}</p>}
      <Button type="submit" variant="primary" disabled={pending || !!state.redirect} className="mt-1 w-full">
        {pending || state.redirect ? "Entrando…" : "Entrar"}
      </Button>
      <p className="text-[12px] text-ink-3">¿Has olvidado la contraseña? Pide al administrador de la plataforma que te la restablezca.</p>
    </form>
  );
}
