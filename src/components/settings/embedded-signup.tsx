"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { Button, Checkbox, Field, Input } from "@/components/ui";
import { FormMessage } from "@/components/ui/client";
import { completeEmbeddedSignup } from "@/server/actions/whatsapp";
import type { ActionState } from "@/server/actions/types";

type FBType = {
  init: (o: Record<string, unknown>) => void;
  login: (cb: (r: { authResponse?: { code?: string } }) => void, o: Record<string, unknown>) => void;
};
declare global {
  interface Window {
    FB?: FBType;
    fbAsyncInit?: () => void;
  }
}

/**
 * Registro insertado oficial de Meta (Embedded Signup). Con "coexistencia" el número
 * sigue funcionando en la app de WhatsApp Business del móvil y se sincroniza con la API.
 */
export function EmbeddedSignup({ appId, configId, graphVersion }: { appId: string; configId: string; graphVersion: string }) {
  const [ready, setReady] = useState(false);
  const [coexistence, setCoexistence] = useState(true);
  const [pin, setPin] = useState("");
  const [local, setLocal] = useState<string | null>(null);
  const session = useRef<{ waba_id?: string; phone_number_id?: string; event?: string }>({});
  const [state, action, pending] = useActionState(completeEmbeddedSignup, { ok: false } as ActionState);
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!/^https:\/\/([a-z]+\.)?facebook\.com$/.test(e.origin)) return;
      try {
        const d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
        if (d?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (d.event === "CANCEL") setLocal(d.data?.current_step ? `Registro cancelado en el paso «${d.data.current_step}».` : "Registro cancelado.");
        else if (d.event === "ERROR") setLocal(`Meta devolvió un error: ${d.data?.error_message ?? "desconocido"}`);
        else session.current = { waba_id: d.data?.waba_id, phone_number_id: d.data?.phone_number_id, event: d.event };
      } catch {
        /* mensajes ajenos */
      }
    };
    window.addEventListener("message", onMessage);
    // SDK de Meta ya cargado por una visita anterior (sistema externo)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (window.FB) setReady(true);
    else {
      window.fbAsyncInit = () => {
        window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version: graphVersion });
        setReady(true);
      };
      const s = document.createElement("script");
      s.src = "https://connect.facebook.net/en_US/sdk.js";
      s.async = true;
      s.crossOrigin = "anonymous";
      s.onerror = () => setLocal("No se pudo cargar el SDK de Meta (¿bloqueador de contenido?).");
      document.body.appendChild(s);
    }
    return () => window.removeEventListener("message", onMessage);
  }, [appId, graphVersion]);

  const start = () => {
    setLocal(null);
    session.current = {};
    window.FB?.login(
      (r) => {
        const code = r.authResponse?.code;
        if (!code) return setLocal("No se completó el registro en Meta.");
        // El evento con los IDs puede llegar justo después del callback
        let tries = 0;
        const wait = () => {
          if (session.current.waba_id && session.current.phone_number_id) {
            const f = formRef.current!;
            const setv = (n: string, v: string) => ((f.elements.namedItem(n) as HTMLInputElement).value = v);
            setv("code", code);
            setv("waba_id", session.current.waba_id);
            setv("phone_number_id", session.current.phone_number_id);
            setv("event", session.current.event ?? "");
            f.requestSubmit();
          } else if (tries++ < 20) setTimeout(wait, 250);
          else setLocal("Meta no devolvió el número seleccionado. Repite el proceso o usa la conexión manual.");
        };
        wait();
      },
      {
        config_id: configId,
        response_type: "code",
        override_default_response_type: true,
        extras: { setup: {}, sessionInfoVersion: "3", ...(coexistence ? { featureType: "whatsapp_business_app_onboarding" } : {}) },
      },
    );
  };

  return (
    <div className="grid gap-3">
      <Checkbox checked={coexistence} onChange={(e) => setCoexistence(e.target.checked)} label="Ya uso este número en la app WhatsApp Business (coexistencia)" hint="Podrás seguir usando la app del móvil; los mensajes enviados desde ella aparecerán en la bandeja y la IA se pausará en esa conversación." />
      {!coexistence && (
        <Field label="PIN de verificación en dos pasos (6 dígitos)" hint="Necesario para registrar un número nuevo en la Cloud API." className="max-w-xs">
          <Input value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" />
        </Field>
      )}
      <form ref={formRef} action={action} className="contents">
        <input type="hidden" name="code" />
        <input type="hidden" name="waba_id" />
        <input type="hidden" name="phone_number_id" />
        <input type="hidden" name="event" />
        <input type="hidden" name="pin" value={pin} readOnly />
      </form>
      <div><Button type="button" variant="primary" disabled={!ready || pending || (!coexistence && pin.length !== 6)} onClick={start}>{pending ? "Conectando…" : ready ? "Conectar con Meta" : "Cargando…"}</Button></div>
      {local && <p className="text-[12.5px] text-danger" role="alert">{local}</p>}
      <FormMessage state={state} />
    </div>
  );
}
