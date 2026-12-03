"use client";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { buttonClass, cx } from "./index";
import type { ActionState } from "@/server/actions/types";

export function SubmitButton({ children, variant = "primary", size, className, pendingText, name, value, disabled }: { children: ReactNode; variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md"; className?: string; pendingText?: string; name?: string; value?: string; disabled?: boolean }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" name={name} value={value} disabled={pending || disabled} className={buttonClass(variant, size, className)} aria-busy={pending}>
      {pending ? (pendingText ?? "Guardando…") : children}
    </button>
  );
}

/** Formulario con estado de acción de servidor: muestra errores y confirmaciones reales. */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess,
  onSuccess,
}: {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  onSuccess?: (s: ActionState) => void;
}) {
  const [state, formAction] = useActionState(action, { ok: false } as ActionState);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok && state.at) {
      if (resetOnSuccess) ref.current?.reset();
      onSuccess?.(state);
    }
  }, [state, resetOnSuccess, onSuccess]);
  return (
    <form ref={ref} action={formAction} className={className}>
      {children}
      <FormMessage state={state} />
    </form>
  );
}

export function FormMessage({ state }: { state: ActionState }) {
  const [hiddenAt, setHiddenAt] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!state.ok || !state.at) return;
    const t = setTimeout(() => setHiddenAt(state.at), 4000);
    return () => clearTimeout(t);
  }, [state]);
  const visible = !state.at || state.at !== hiddenAt;
  if (!visible || (!state.error && !state.message)) return null;
  return (
    <p role={state.error ? "alert" : "status"} className={cx("mt-2 text-[12.5px]", state.error ? "text-danger" : "text-accent")}>
      {state.error ?? state.message}
      {state.secret && (
        <code className="mt-1.5 block rounded border border-line bg-subtle px-2 py-1.5 font-mono text-[12px] break-all text-ink select-all">{state.secret}</code>
      )}
    </p>
  );
}

export function ConfirmSubmit({ children, message, variant = "danger", size = "sm" }: { children: ReactNode; message: string; variant?: "primary" | "secondary" | "ghost" | "danger"; size?: "sm" | "md" }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className={buttonClass(variant, size)}
      onClick={(e) => {
        if (!confirm(message)) e.preventDefault();
      }}
    >
      {pending ? "…" : children}
    </button>
  );
}
