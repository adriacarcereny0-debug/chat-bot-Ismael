"use client";
import { useActionState } from "react";
import { importCatalog } from "@/server/actions/catalog";
import type { ActionState } from "@/server/actions/types";
import { FormMessage, SubmitButton } from "@/components/ui/client";
import { Notice } from "@/components/ui";

type Report = { created: number; updated: number; variants: number; errors: { row: number; message: string }[] };

export function ImportForm() {
  const [state, action] = useActionState(importCatalog, { ok: false } as ActionState);
  const report = state.ok ? (state.data as Report) : null;
  return (
    <div className="grid gap-4">
      <form action={action} className="grid max-w-md gap-3">
        <input type="file" name="file" required accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="text-[13px]" />
        <div><SubmitButton pendingText="Importando…">Importar</SubmitButton></div>
        <FormMessage state={state} />
      </form>
      {report && report.errors.length > 0 && (
        <Notice tone="warn" title={`${report.errors.length} filas no se importaron`}>
          <ul className="mt-1 max-h-64 overflow-y-auto">
            {report.errors.slice(0, 200).map((e, i) => <li key={i}>Fila {e.row}: {e.message}</li>)}
          </ul>
        </Notice>
      )}
    </div>
  );
}
