"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import clsx from "clsx";
import { Bell, Boxes, Bot, ChartNoAxesColumn, Inbox, KanbanSquare, ListChecks, Menu, Receipt, Settings, Shield, Truck, Workflow, X } from "lucide-react";

const ICONS = { home: ChartNoAxesColumn, inbox: Inbox, crm: KanbanSquare, products: Boxes, sales: Receipt, ai: Bot, automations: Workflow, logistics: Truck, settings: Settings, admin: Shield, bell: Bell, setup: ListChecks };
export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; badge?: number; urgent?: boolean };

export function Nav({ items, header, footer }: { items: NavItem[]; header: React.ReactNode; footer: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const isActive = (href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(href + "/"));
  const list = (
    <nav className="grid gap-px px-2">
      {items.map((it) => {
        const Icon = ICONS[it.icon];
        const active = isActive(it.href);
        return (
          <Link
            key={it.href}
            href={it.href}
            onClick={() => setOpen(false)}
            className={clsx("flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px]", active ? "bg-subtle font-medium text-ink" : "text-ink-2 hover:bg-subtle/70 hover:text-ink")}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.75} aria-hidden />
            <span className="flex-1 truncate">{it.label}</span>
            {!!it.badge && <span className={clsx("min-w-5 rounded px-1 text-center text-[11px] font-medium tabular", it.urgent ? "bg-danger text-white" : "bg-line text-ink-2")}>{it.badge > 99 ? "99+" : it.badge}</span>}
          </Link>
        );
      })}
    </nav>
  );
  return (
    <>
      <div className="sticky top-0 z-30 flex h-12 items-center justify-between border-b border-line bg-bg/95 px-3 backdrop-blur md:hidden">
        <button type="button" onClick={() => setOpen(true)} className="rounded p-1.5 hover:bg-subtle" aria-label="Abrir menú">
          <Menu className="size-5" />
        </button>
        <span className="text-[13px] font-semibold">Mueblebot</span>
        <span className="w-8" />
      </div>
      {open && <div className="fixed inset-0 z-40 bg-ink/20 md:hidden" onClick={() => setOpen(false)} aria-hidden />}
      <aside
        className={clsx(
          "fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r border-line bg-bg transition-transform md:sticky md:top-0 md:z-auto md:h-dvh md:translate-x-0",
          open ? "translate-x-0" : "-translate-x-full",
        )}
      >
        <div className="flex items-center justify-between px-3 pt-3 pb-2">
          <div className="min-w-0 flex-1">{header}</div>
          <button type="button" onClick={() => setOpen(false)} className="ml-1 rounded p-1 hover:bg-subtle md:hidden" aria-label="Cerrar menú">
            <X className="size-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto py-2">{list}</div>
        <div className="border-t border-line p-2">{footer}</div>
      </aside>
    </>
  );
}
