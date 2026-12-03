"use client";
import { ChevronsUpDown } from "lucide-react";
import { switchOrg } from "@/server/actions/session";

export function OrgSwitcher({ current, orgs }: { current: { id: string; name: string }; orgs: { id: string; name: string }[] }) {
  if (orgs.length < 2) {
    return (
      <div className="flex h-8 items-center gap-2 px-1.5">
        <span className="grid size-5 shrink-0 place-items-center rounded bg-ink text-[11px] font-semibold text-white">{current.name.slice(0, 1).toUpperCase()}</span>
        <span className="truncate text-[13px] font-semibold">{current.name}</span>
      </div>
    );
  }
  return (
    <form action={switchOrg} className="relative">
      <span className="pointer-events-none absolute top-1.5 left-1.5 grid size-5 place-items-center rounded bg-ink text-[11px] font-semibold text-white">{current.name.slice(0, 1).toUpperCase()}</span>
      <select
        name="org_id"
        defaultValue={current.id}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="h-8 w-full appearance-none truncate rounded-md bg-transparent pr-6 pl-8 text-[13px] font-semibold hover:bg-subtle"
        aria-label="Cambiar de empresa"
      >
        {orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      <ChevronsUpDown className="pointer-events-none absolute top-2 right-1.5 size-4 text-ink-3" />
    </form>
  );
}
