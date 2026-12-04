"use client";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { signUp, type AuthState } from "@/server/actions/auth";
import { Button, Field, Input } from "@/components/ui";

export function SignupForm({ next = "/onboarding" }: { next?: string }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(signUp, {} as AuthState);
  useEffect(() => {
    if (state.redirect) {
      router.replace(state.redirect);
      router.refresh();
    }
  }, [state, router]);
  return (
    <form action={action} className="grid gap-3.5">
      <input type="hidden" name="next" value={next} />
      <Field label="Email de trabajo" htmlFor="email">
        <Input id="email" name="email" type="email" defaultValue={state.email} required autoComplete="email" />
      </Field>
      <Field label="Contraseña" hint="Mínimo 10 caracteres." htmlFor="password">
        <Input id="password" name="password" type="password" required minLength={10} autoComplete="new-password" />
      </Field>
      {state.error && <p role="alert" className="text-[12.5px] text-danger">{state.error}</p>}
      <Button type="submit" variant="primary" disabled={pending || !!state.redirect} className="mt-1 w-full">
        {pending || state.redirect ? "Creando…" : "Crear cuenta"}
      </Button>
    </form>
  );
}
