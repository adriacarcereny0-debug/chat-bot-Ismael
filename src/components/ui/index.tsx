import Link from "next/link";
import clsx from "clsx";
import type { ComponentProps, ReactNode } from "react";

export { clsx as cx };

type Variant = "primary" | "secondary" | "ghost" | "danger";
type Size = "sm" | "md";

export function buttonClass(variant: Variant = "secondary", size: Size = "md", extra?: string) {
  return clsx(
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none select-none",
    size === "sm" ? "h-7 px-2.5 text-[12.5px] rounded-[5px]" : "h-8 px-3 text-[13px] rounded-md",
    variant === "primary" && "bg-ink text-white hover:bg-ink/85",
    variant === "secondary" && "border border-line-strong bg-surface text-ink hover:bg-subtle",
    variant === "ghost" && "text-ink-2 hover:bg-subtle hover:text-ink",
    variant === "danger" && "border border-danger/30 bg-surface text-danger hover:bg-danger-soft",
    extra,
  );
}

export function Button({ variant, size, className, ...p }: ComponentProps<"button"> & { variant?: Variant; size?: Size }) {
  return <button type={p.type ?? "button"} className={buttonClass(variant, size, className)} {...p} />;
}

export function LinkButton({ variant, size, className, ...p }: ComponentProps<typeof Link> & { variant?: Variant; size?: Size }) {
  return <Link className={buttonClass(variant, size, className)} {...p} />;
}

const field = "w-full rounded-md border border-line-strong bg-surface px-2.5 text-[13px] text-ink placeholder:text-ink-3 focus:border-ink/40 focus:outline-none focus:ring-2 focus:ring-accent/15 disabled:bg-subtle";

export function Input({ className, ...p }: ComponentProps<"input">) {
  return <input className={clsx(field, "h-8", className)} {...p} />;
}
export function Textarea({ className, ...p }: ComponentProps<"textarea">) {
  return <textarea className={clsx(field, "py-1.5 leading-relaxed", className)} {...p} />;
}
export function Select({ className, ...p }: ComponentProps<"select">) {
  return <select className={clsx(field, "h-8 pr-7", className)} {...p} />;
}
export function Checkbox({ label, hint, ...p }: ComponentProps<"input"> & { label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="flex items-start gap-2.5 py-1 text-[13px]">
      <input type="checkbox" className="mt-[3px] size-3.5 accent-[var(--color-accent)]" {...p} />
      <span>
        <span className="text-ink">{label}</span>
        {hint && <span className="block text-[12px] text-ink-3">{hint}</span>}
      </span>
    </label>
  );
}

export function Field({ label, hint, children, className, htmlFor, group }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string; htmlFor?: string; group?: boolean }) {
  if (group) {
    return (
      <fieldset className={clsx("grid gap-1", className)}>
        <legend className="mb-1 text-[12px] font-medium text-ink-2">{label}</legend>
        {children}
        {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
      </fieldset>
    );
  }
  if (htmlFor) {
    return (
      <div className={clsx("grid gap-1", className)}>
        <label htmlFor={htmlFor} className="text-[12px] font-medium text-ink-2">
          {label}
        </label>
        {children}
        {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
      </div>
    );
  }
  // Sin htmlFor, la etiqueta envuelve el control para asociarlos de forma implícita (accesibilidad)
  return (
    <div className={clsx("grid gap-1", className)}>
      <label className="grid gap-1">
        <span className="text-[12px] font-medium text-ink-2">{label}</span>
        {children}
      </label>
      {hint && <p className="text-[12px] text-ink-3">{hint}</p>}
    </div>
  );
}

type Tone = "neutral" | "accent" | "warn" | "danger" | "info";
export function Badge({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span
      className={clsx(
        "inline-flex h-5 items-center gap-1 rounded-[4px] px-1.5 text-[11.5px] font-medium whitespace-nowrap",
        tone === "neutral" && "bg-subtle text-ink-2",
        tone === "accent" && "bg-accent-soft text-accent",
        tone === "warn" && "bg-warn-soft text-warn",
        tone === "danger" && "bg-danger-soft text-danger",
        tone === "info" && "bg-info-soft text-info",
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Dot({ tone = "neutral" }: { tone?: Tone }) {
  return <span className={clsx("inline-block size-1.5 rounded-full", { neutral: "bg-ink-3", accent: "bg-accent", warn: "bg-warn", danger: "bg-danger", info: "bg-info" }[tone])} />;
}

export function PageHeader({ title, description, actions, children }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="border-b border-line px-5 pt-5 pb-0 md:px-8">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4">
        <div className="min-w-0">
          <h1 className="text-[17px] font-semibold tracking-[-0.01em]">{title}</h1>
          {description && <p className="mt-0.5 max-w-2xl text-[13px] text-ink-2">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}

export function Tabs({ items, active }: { items: { href: string; label: string; count?: number }[]; active: string }) {
  return (
    <nav className="-mb-px flex gap-4 overflow-x-auto text-[13px]">
      {items.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          className={clsx("border-b-2 pb-2.5 whitespace-nowrap", t.href === active ? "border-ink font-medium text-ink" : "border-transparent text-ink-2 hover:text-ink")}
        >
          {t.label}
          {t.count !== undefined && <span className="ml-1.5 text-ink-3 tabular">{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("px-5 py-5 md:px-8 md:py-6", className)}>{children}</div>;
}

export function Section({ title, description, children, actions, className }: { title: ReactNode; description?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <section className={clsx("grid gap-x-10 gap-y-4 border-b border-line py-6 first:pt-0 last:border-0 lg:grid-cols-[240px_minmax(0,1fr)]", className)}>
      <div>
        <h2 className="text-[13.5px] font-semibold">{title}</h2>
        {description && <p className="mt-1 text-[12.5px] leading-relaxed text-ink-2">{description}</p>}
        {actions && <div className="mt-3">{actions}</div>}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx("rounded-lg border border-line bg-surface", className)}>{children}</div>;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed border-line-strong px-5 py-8">
      <p className="text-[13.5px] font-medium">{title}</p>
      {children && <div className="max-w-md text-[13px] text-ink-2">{children}</div>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

export function Table({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx("overflow-x-auto rounded-lg border border-line bg-surface", className)}>
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  );
}
export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={clsx("border-b border-line bg-subtle/60 px-3 py-2 text-[11.5px] font-medium tracking-wide text-ink-3 uppercase", className)}>{children}</th>;
}
export function Td({ children, className, colSpan, title }: { children?: ReactNode; className?: string; colSpan?: number; title?: string }) {
  return (
    <td colSpan={colSpan} title={title} className={clsx("border-b border-line px-3 py-2.5 align-middle last:border-0 [tr:last-child>&]:border-0", className)}>
      {children}
    </td>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: Tone }) {
  return (
    <div className="min-w-0 px-4 py-3.5">
      <p className="text-[12px] text-ink-2">{label}</p>
      <p className={clsx("mt-1 text-[20px] font-semibold tracking-[-0.02em] tabular", tone === "danger" && "text-danger", tone === "warn" && "text-warn")}>{value}</p>
      {sub && <p className="mt-0.5 truncate text-[12px] text-ink-3">{sub}</p>}
    </div>
  );
}

export function Notice({ tone = "info", children, title }: { tone?: Tone; title?: ReactNode; children: ReactNode }) {
  return (
    <div
      className={clsx(
        "rounded-md border px-3 py-2.5 text-[12.5px] leading-relaxed",
        tone === "info" && "border-info/20 bg-info-soft text-ink",
        tone === "warn" && "border-warn/25 bg-warn-soft text-ink",
        tone === "danger" && "border-danger/25 bg-danger-soft text-ink",
        tone === "accent" && "border-accent/20 bg-accent-soft text-ink",
        tone === "neutral" && "border-line bg-subtle text-ink",
      )}
    >
      {title && <p className="mb-0.5 font-medium">{title}</p>}
      {children}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-line-strong bg-surface px-1 font-mono text-[11px] text-ink-2">{children}</kbd>;
}
