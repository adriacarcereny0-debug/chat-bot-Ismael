import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/shell";
import { MfaChallenge } from "@/components/auth/mfa";
import { currentUser } from "@/server/auth";

export const metadata = { title: "Verificación" };
export const dynamic = "force-dynamic";

export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const u = await currentUser();
  if (!u) redirect("/login");
  const { next } = await searchParams;
  if (u.aal === "aal2") redirect(next?.startsWith("/") ? next : "/");
  return (
    <AuthShell title="Verificación en dos pasos" subtitle="Introduce el código de tu app de autenticación.">
      <MfaChallenge next={next?.startsWith("/") ? next : "/"} />
    </AuthShell>
  );
}
