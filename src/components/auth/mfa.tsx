"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { supabaseBrowser } from "@/lib/supabase/browser";
import { Button, Field, Input, Notice } from "@/components/ui";

/** Verificación TOTP en el inicio de sesión. */
export function MfaChallenge({ next }: { next: string }) {
  const router = useRouter();
  const sb = supabaseBrowser();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    sb?.auth.mfa.listFactors().then(({ data }) => setFactorId(data?.totp.find((f) => f.status === "verified")?.id ?? null));
  }, [sb]);
  if (!sb) return null;
  async function verify(e: React.FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setError(null);
    const { error } = await sb!.auth.mfa.challengeAndVerify({ factorId, code: code.replace(/\s/g, "") });
    if (error) return setError("Código incorrecto o caducado.");
    router.replace(next);
    router.refresh();
  }
  return (
    <form onSubmit={verify} className="grid gap-3.5">
      <Field label="Código de 6 dígitos" htmlFor="code">
        <Input id="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} required value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-[0.3em]" autoFocus />
      </Field>
      {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
      <Button type="submit" variant="primary" disabled={!factorId} className="w-full">
        Verificar
      </Button>
    </form>
  );
}

/** Alta y baja del segundo factor (app de autenticación). */
export function MfaEnroll({ required }: { required: boolean }) {
  const router = useRouter();
  const sb = supabaseBrowser();
  const [factors, setFactors] = useState<{ id: string; friendly_name?: string; created_at: string }[] | null>(null);
  const [enroll, setEnroll] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () => sb?.auth.mfa.listFactors().then(({ data }) => setFactors((data?.totp ?? []).filter((f) => f.status === "verified")));
  useEffect(() => {
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!sb) return <Notice tone="warn">La verificación en dos pasos requiere Supabase Auth configurado.</Notice>;

  async function start() {
    setMsg(null);
    const { data, error } = await sb!.auth.mfa.enroll({ factorType: "totp", friendlyName: `App ${new Date().toLocaleDateString("es-ES")}` });
    if (error) return setMsg({ ok: false, text: error.message });
    setEnroll({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }
  async function confirm(e: React.FormEvent) {
    e.preventDefault();
    if (!enroll) return;
    const { error } = await sb!.auth.mfa.challengeAndVerify({ factorId: enroll.id, code: code.replace(/\s/g, "") });
    if (error) return setMsg({ ok: false, text: "Código incorrecto." });
    setEnroll(null);
    setCode("");
    setMsg({ ok: true, text: "Verificación en dos pasos activada." });
    await load();
    router.refresh();
  }
  async function remove(id: string) {
    if (!window.confirm("¿Desactivar este segundo factor?")) return;
    const { error } = await sb!.auth.mfa.unenroll({ factorId: id });
    if (error) return setMsg({ ok: false, text: error.message });
    await load();
    router.refresh();
  }

  return (
    <div className="grid gap-3">
      {required && !factors?.length && <Notice tone="warn">Tu empresa exige verificación en dos pasos. Actívala para continuar.</Notice>}
      {factors?.map((f) => (
        <div key={f.id} className="flex items-center justify-between rounded-md border border-line px-3 py-2">
          <span className="text-[13px]">{f.friendly_name ?? "App de autenticación"} · activa desde {new Date(f.created_at).toLocaleDateString("es-ES")}</span>
          <Button size="sm" variant="danger" onClick={() => remove(f.id)}>
            Desactivar
          </Button>
        </div>
      ))}
      {!enroll && factors && factors.length === 0 && (
        <div>
          <Button variant="primary" onClick={start}>
            Activar app de autenticación
          </Button>
        </div>
      )}
      {enroll && (
        <form onSubmit={confirm} className="grid max-w-sm gap-3">
          <p className="text-[13px] text-ink-2">Escanea el código con Google Authenticator, 1Password, Authy… y escribe el código que muestra.</p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={enroll.qr} alt="Código QR para la app de autenticación" className="size-40 rounded border border-line bg-white p-2" />
          <p className="text-[12px] text-ink-3">
            Clave manual: <code className="font-mono select-all">{enroll.secret}</code>
          </p>
          <Input inputMode="numeric" placeholder="123456" value={code} onChange={(e) => setCode(e.target.value)} className="font-mono tracking-[0.3em]" />
          <Button type="submit" variant="primary">
            Confirmar
          </Button>
        </form>
      )}
      {msg && <p className={msg.ok ? "text-[12.5px] text-accent" : "text-[12.5px] text-danger"}>{msg.text}</p>}
    </div>
  );
}
