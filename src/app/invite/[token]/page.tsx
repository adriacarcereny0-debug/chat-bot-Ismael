import Link from "next/link";
import { db } from "@/lib/db";
import { sha256 } from "@/lib/crypto";
import { AuthShell } from "@/components/auth/shell";
import { ActionForm, SubmitButton } from "@/components/ui/client";
import { LinkButton, Notice } from "@/components/ui";
import { acceptInvitation } from "@/server/actions/onboarding";
import { currentUser } from "@/server/auth";

export const dynamic = "force-dynamic";
const ROLE: Record<string, string> = { admin: "administrador", manager: "responsable", agent: "agente", viewer: "solo lectura" };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const [inv] = await db()`select i.email, i.role, o.name from invitations i join organizations o on o.id = i.org_id
    where i.token_hash = ${sha256(token)} and i.accepted_at is null and i.expires_at > now()`;
  if (!inv) {
    return (
      <AuthShell title="Invitación no válida">
        <Notice tone="warn">La invitación no existe, ya se usó o ha caducado. Pide una nueva a tu responsable.</Notice>
      </AuthShell>
    );
  }
  const u = await currentUser();
  const next = `/invite/${token}`;
  return (
    <AuthShell title={`Únete a ${inv.name}`} subtitle={`Te han invitado como ${ROLE[inv.role] ?? inv.role} (${inv.email}).`}>
      {u ? (
        <ActionForm action={acceptInvitation}>
          <input type="hidden" name="token" value={token} />
          <SubmitButton className="w-full">Aceptar invitación</SubmitButton>
        </ActionForm>
      ) : (
        <div className="grid gap-2">
          <LinkButton href={`/login?next=${encodeURIComponent(next)}`} variant="primary" className="w-full">
            Entrar para aceptar
          </LinkButton>
          <Link href={`/signup?next=${encodeURIComponent(next)}`} className="text-center text-[12.5px] text-ink-2 hover:underline">
            No tengo cuenta
          </Link>
        </div>
      )}
    </AuthShell>
  );
}
