import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/shell";
import { LoginForm } from "@/components/auth/login-form";
import { currentUser } from "@/server/auth";

export const metadata = { title: "Entrar" };
export const dynamic = "force-dynamic";

export default async function LoginPage() {
  const u = await currentUser();
  if (u && (u.dev || !u.hasMfa || u.aal === "aal2")) redirect("/");
  return (
    <AuthShell title="Entrar" subtitle="Accede al panel de tu tienda.">
      <Suspense>
        <LoginForm />
      </Suspense>
      <p className="mt-6 text-[12.5px] text-ink-2">
        ¿Nueva tienda?{" "}
        <Link href="/signup" className="font-medium text-ink underline-offset-2 hover:underline">
          Crear cuenta
        </Link>
      </p>
    </AuthShell>
  );
}
