export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center px-4 py-10">
      <div className="w-full max-w-[360px]">
        <div className="mb-8 flex items-center gap-2">
          <span className="grid size-6 place-items-center rounded bg-ink text-[12px] font-semibold text-white">M</span>
          <span className="text-[14px] font-semibold">Mueblebot</span>
        </div>
        <h1 className="text-[19px] font-semibold tracking-[-0.01em]">{title}</h1>
        {subtitle && <p className="mt-1 text-[13px] text-ink-2">{subtitle}</p>}
        <div className="mt-6">{children}</div>
      </div>
    </div>
  );
}
