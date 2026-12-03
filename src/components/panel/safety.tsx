import Link from "next/link";
import { ActionForm, ConfirmSubmit } from "@/components/ui/client";
import { emergencyStop } from "@/server/actions/safety";

/** Estado de seguridad visible en todo el panel: parada de emergencia y modo prueba. */
export function SafetyStatus({ aiEnabled, platformAi, testMode, canStop }: { aiEnabled: boolean; platformAi: boolean; testMode: boolean; canStop: boolean }) {
  if (!platformAi) {
    return <p className="rounded-md bg-danger-soft px-2 py-1.5 text-[12px] font-medium text-danger">IA detenida por la plataforma</p>;
  }
  if (!aiEnabled) {
    return (
      <Link href="/settings/safety" className="rounded-md bg-danger-soft px-2 py-1.5 text-[12px] font-medium text-danger hover:underline">
        IA detenida · reanudar
      </Link>
    );
  }
  return (
    <div className="grid gap-1">
      {testMode && (
        <Link href="/settings/safety" className="rounded-md bg-warn-soft px-2 py-1.5 text-[12px] text-warn hover:underline" title="El asistente no envía nada a clientes reales">
          Modo prueba: sin envíos reales
        </Link>
      )}
      {canStop && (
        <ActionForm action={emergencyStop} className="[&_p]:px-2 [&_p]:text-[11.5px]">
          <ConfirmSubmit message="¿Detener la IA y todos los envíos automáticos ahora? Las conversaciones pasarán al equipo hasta que la reactives." variant="danger" size="sm">
            Parada de emergencia
          </ConfirmSubmit>
        </ActionForm>
      )}
    </div>
  );
}
