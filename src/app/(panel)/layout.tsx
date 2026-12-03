import Link from "next/link";
import { LogOut } from "lucide-react";
import { db } from "@/lib/db";
import { requirePage, can } from "@/server/auth";
import { signOut } from "@/server/actions/session";
import { Nav, type NavItem } from "@/components/panel/nav";
import { OrgSwitcher } from "@/components/panel/org-switcher";
import { DesktopAlerts } from "@/components/panel/alerts";

export const dynamic = "force-dynamic";

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requirePage("viewer");
  const sql = db();
  const [counts] = await sql`select
      (select count(*)::int from conversations where org_id = ${ctx.orgId} and status = 'open' and mode = 'manual' and handoff_reason is not null) as pending_human,
      (select count(*)::int from conversations where org_id = ${ctx.orgId} and status = 'open' and priority = 'urgent') as urgent,
      (select count(*)::int from notifications where org_id = ${ctx.orgId} and read_at is null and (user_id is null or user_id = ${ctx.user.id})) as notifications,
      (select count(*)::int from whatsapp_accounts where org_id = ${ctx.orgId} and status = 'connected') as wa_connected`;

  const items: NavItem[] = [
    { href: "/", label: "Inicio", icon: "home" },
    { href: "/inbox", label: "Bandeja", icon: "inbox", badge: counts.pending_human, urgent: counts.urgent > 0 },
    { href: "/crm", label: "Clientes", icon: "crm" },
    { href: "/products", label: "Catálogo", icon: "products" },
    { href: "/sales", label: "Ventas", icon: "sales" },
    { href: "/ai", label: "Asistente IA", icon: "ai" },
    { href: "/automations", label: "Automatizaciones", icon: "automations" },
    { href: "/logistics", label: "Entregas", icon: "logistics" },
    { href: "/notifications", label: "Avisos", icon: "bell", badge: counts.notifications },
  ];
  if (can(ctx, "admin")) items.push({ href: "/settings", label: "Ajustes", icon: "settings" });
  if (ctx.isPlatformAdmin) items.push({ href: "/admin", label: "Plataforma", icon: "admin" });

  return (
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
  );
}
