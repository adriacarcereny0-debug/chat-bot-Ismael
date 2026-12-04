"use client";
import { useActionState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { mfaEnroll, verifyMfa, type AuthState, type EnrollState } from "@/server/actions/auth";
import { Button, Field, Input, Notice } from "@/components/ui";

const codeInput = "font-mono tracking-[0.3em]";

/** Verificación TOTP en el inicio de sesión. */
export function MfaChallenge({ next }: { next: string }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(verifyMfa, {} as AuthState);
  useEffect(() => {
    if (state.redirect) {
      router.replace(state.redirect);
      router.refresh();
    }
  }, [state, router]);
  return (
    <form action={action} className="grid gap-3.5">
      <input type="hidden" name="next" value={next} />
      <Field label="Código de 6 dígitos" htmlFor="code">
        <Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required className={codeInput} autoFocus />
      </Field>
      {state.error && <p role="alert" className="text-[12.5px] text-danger">{state.error}</p>}
      <Button type="submit" variant="primary" disabled={pending} className="w-full">
        Verificar
      </Button>
    </form>
  );
}

/** Alta y baja del segundo factor (app de autenticación). */
export function MfaEnroll({ required, enabled }: { required: boolean; enabled: boolean }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(mfaEnroll, {} as EnrollState);
  useEffect(() => {
    if (state.done) router.refresh();
  }, [state, router]);

  if (enabled) {
    return (
      <form action={action} className="grid max-w-sm gap-3">
        <p className="text-[13px]">Verificación en dos pasos <strong>activada</strong>.</p>
        <input type="hidden" name="op" value="disable" />
        <Field label="Para desactivarla, escribe un código de tu app" htmlFor="off-code">
          <Input id="off-code" name="code" inputMode="numeric" placeholder="123456" required className={codeInput} />
        </Field>
        {state.error && <p role="alert" className="text-[12.5px] text-danger">{state.error}</p>}
        <div><Button type="submit" size="sm" variant="danger" disabled={pending}>Desactivar</Button></div>
      </form>
    );
  }
  return (
    <div className="grid gap-3">
      {required && <Notice tone="warn">Tu empresa exige verificación en dos pasos. Actívala para continuar.</Notice>}
      {state.done && <p className="text-[12.5px] text-accent">Verificación en dos pasos actualizada.</p>}
      {!state.qr ? (
        <form action={action}>
          <input type="hidden" name="op" value="start" />
          <Button type="submit" variant="primary" disabled={pending}>Activar app de autenticación</Button>
        </form>
      ) : (
        <form action={action} className="grid max-w-sm gap-3">
          <input type="hidden" name="op" value="confirm" />
          <p className="text-[13px] text-ink-2">Escanea el código con Google Authenticator, 1Password, Authy… y escribe el código que muestra.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={state.qr} alt="Código QR para la app de autenticación" className="size-44 rounded border border-line bg-white p-2" />
          <p className="text-[12px] text-ink-3">Clave manual: <code className="font-mono select-all">{state.secret}</code></p>
          <Input name="code" inputMode="numeric" placeholder="123456" required className={codeInput} />
          <Button type="submit" variant="primary" disabled={pending}>Confirmar</Button>
        </form>
      )}
      {state.error && <p role="alert" className="text-[12.5px] text-danger">{state.error}</p>}
    </div>
  );
}
