import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/shell";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { Field, Input, Select } from "@/components/ui";
import { createOrganization } from "@/server/actions/onboarding";
import { currentUser, orgContext } from "@/server/auth";

export const metadata = { title: "Tu tienda" };
export const dynamic = "force-dynamic";

export default async function Onboarding() {
  const u = await currentUser();
  if (!u) redirect("/login");
  if (await orgContext()) redirect("/");
  return (
    <AuthShell title="Datos de tu tienda" subtitle="Podrás cambiarlos más adelante en Ajustes.">
      <ActionForm action={createOrganization} className="grid gap-3.5">
        <Field label="Nombre comercial" htmlFor="name">
          <Input id="name" name="name" required minLength={2} maxLength={80} placeholder="Muebles García" />
        </Field>
        <Field label="Zona horaria" htmlFor="timezone">
          <Select id="timezone" name="timezone" defaultValue="Europe/Madrid">
            {["Europe/Madrid", "Atlantic/Canary", "Europe/Lisbon", "Europe/Paris", "Europe/London", "America/Mexico_City", "America/Bogota", "America/Argentina/Buenos_Aires", "America/Santiago", "America/Lima"].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </Select>
        </Field>
        <Field label="Moneda" htmlFor="currency">
          <Select id="currency" name="currency" defaultValue="EUR">
            {["EUR", "USD", "MXN", "COP", "ARS", "CLP", "PEN", "GBP"].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </Select>
        </Field>
        <SubmitButton className="mt-1 w-full" pendingText="Creando…">
          Continuar
        </SubmitButton>
      </ActionForm>
    </AuthShell>
  );
}
