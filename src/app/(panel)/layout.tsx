import Link from "next/link";
import { LogOut } from "lucide-react";
import { db } from "@/lib/db";
import { env, salesEnabled } from "@/lib/env";
import { requirePage, can } from "@/server/auth";
import { signOut } from "@/server/actions/session";
import { Nav, type NavItem } from "@/components/panel/nav";
import { OrgSwitcher } from "@/components/panel/org-switcher";
import { DesktopAlerts } from "@/components/panel/alerts";
import { SafetyStatus } from "@/components/panel/safety";

export const dynamic = "force-dynamic";

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requirePage("viewer");
  const sql = db();
  const [counts] = await sql`select
      (select count(*)::int from conversations where org_id = ${ctx.orgId} and not is_sandbox and status = 'open' and mode = 'manual' and handoff_reason is not null) as pending_human,
      (select count(*)::int from conversations where org_id = ${ctx.orgId} and not is_sandbox and status = 'open' and priority = 'urgent') as urgent,
      (select count(*)::int from notifications where org_id = ${ctx.orgId} and read_at is null and (user_id is null or user_id = ${ctx.user.id})) as notifications,
      (select count(*)::int from whatsapp_accounts where org_id = ${ctx.orgId} and status = 'connected') as wa_connected,
      (select ai_enabled from organizations where id = ${ctx.orgId}) as ai_enabled,
      (select test_mode from organizations where id = ${ctx.orgId}) as test_mode,
      coalesce((select value <> 'false'::jsonb from platform_flags where key = 'ai_enabled'), true) as platform_ai`;

  const sales = salesEnabled();
  const items: NavItem[] = [
    { href: "/", label: "Inicio", icon: "home" },
    ...(can(ctx, "admin") && counts.test_mode ? [{ href: "/setup", label: "Puesta en marcha", icon: "setup" } as NavItem] : []),
    { href: "/inbox", label: "Bandeja", icon: "inbox", badge: counts.pending_human, urgent: counts.urgent > 0 },
    { href: "/crm", label: "Clientes", icon: "crm" },
    { href: "/products", label: "Catálogo", icon: "products" },
    ...(sales ? [{ href: "/sales", label: "Ventas", icon: "sales" } as NavItem] : []),
    { href: "/ai", label: "Asistente IA", icon: "ai" },
    ...(sales ? [{ href: "/automations", label: "Automatizaciones", icon: "automations" } as NavItem, { href: "/logistics", label: "Entregas", icon: "logistics" } as NavItem] : []),
    { href: "/notifications", label: "Avisos", icon: "bell", badge: counts.notifications },
  ];
  if (can(ctx, "admin")) items.push({ href: "/settings", label: "Ajustes", icon: "settings" });
  if (can(ctx, "admin") && !counts.test_mode) items.push({ href: "/setup", label: "Puesta en marcha", icon: "setup" });
  if (ctx.isPlatformAdmin) items.push({ href: "/admin", label: "Plataforma", icon: "admin" });

  const appEnv = env().APP_ENV;
  return (
    <>
    {appEnv === "staging" && <div className="bg-warn px-3 py-1 text-center text-[12px] font-medium text-white">STAGING · entorno de pruebas separado de producción: los pagos son de prueba</div>}
    <div className="md:flex">
      <Nav
        items={items}
        header={<OrgSwitcher current={{ id: ctx.orgId, name: ctx.org.name }} orgs={ctx.orgs} />}
        footer={
          <div className="grid gap-1">
            {counts.wa_connected === 0 && (
              <Link href="/settings/whatsapp" className="rounded-md bg-warn-soft px-2 py-1.5 text-[12px] text-warn hover:underline">
                WhatsApp sin conectar
              </Link>
            )}
            <SafetyStatus aiEnabled={counts.ai_enabled} platformAi={counts.platform_ai} testMode={counts.test_mode} canStop={can(ctx, "manager")} />
            <DesktopAlerts />
            {ctx.user.dev && <p className="px-2 text-[11.5px] text-warn">Acceso de desarrollo</p>}
            <div className="flex items-center gap-2 px-2 py-1">
              <Link href="/settings/security" className="min-w-0 flex-1 truncate text-[12px] text-ink-2 hover:text-ink" title={`${ctx.user.email} · Seguridad de la cuenta`}>
                {ctx.user.email}
              </Link>
              <form action={signOut}>
                <button type="submit" className="rounded p-1 text-ink-3 hover:bg-subtle hover:text-ink" aria-label="Cerrar sesión" title="Cerrar sesión">
                  <LogOut className="size-3.5" />
                </button>
              </form>
            </div>
          </div>
        }
      />
      <main className="min-w-0 flex-1">{children}</main>
    </div>
    </>
  );
}
