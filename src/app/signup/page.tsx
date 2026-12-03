import Link from "next/link";
import { AuthShell } from "@/components/auth/shell";
import { SignupForm } from "@/components/auth/signup-form";

export const metadata = { title: "Crear cuenta" };

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <AuthShell title="Crea tu cuenta" subtitle="Conecta tu WhatsApp Business y empieza a atender con IA.">
      <SignupForm next={next?.startsWith("/") ? next : "/onboarding"} />
      <p className="mt-6 text-[12.5px] text-ink-2">
        ¿Ya tienes cuenta?{" "}
        <Link href="/login" className="font-medium text-ink hover:underline">
          Entrar
        </Link>
      </p>
    </AuthShell>
  );
}
