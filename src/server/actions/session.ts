"use server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { orgContext } from "@/server/auth";
import { supabaseServer } from "@/lib/supabase/server";

export async function switchOrg(fd: FormData) {
  const ctx = await orgContext();
  const id = String(fd.get("org_id") ?? "");
  if (ctx?.orgs.some((o) => o.id === id)) {
    (await cookies()).set("mb_org", id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
  }
  redirect("/");
}

export async function signOut() {
  const sb = await supabaseServer();
  await sb?.auth.signOut();
  (await cookies()).delete("mb_org");
  redirect("/login");
}
