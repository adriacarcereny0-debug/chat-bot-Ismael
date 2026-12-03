import { NextResponse, type NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";

const PUBLIC = [/^\/login/, /^\/signup/, /^\/invite\//, /^\/pago\//, /^\/api\/(webhooks|health|v1)\//, /^\/legal/];

/**
 * Refresca la sesión de Supabase en cada petición y protege el panel.
 * La autorización real (rol, empresa, 2FA) se valida en el servidor en cada página y acción.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC.some((r) => r.test(path));
  const reqHeaders = new Headers(request.headers);
  reqHeaders.set("x-mb-path", path);
  let response = NextResponse.next({ request: { headers: reqHeaders } });

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    // Sin Supabase sólo se admite el acceso de desarrollo (fuera de producción)
    if (!isPublic && !(process.env.NODE_ENV !== "production" && process.env.DEV_AUTH_BYPASS_EMAIL)) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    return response;
  }

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (list) => {
        for (const c of list) request.cookies.set(c.name, c.value);
        reqHeaders.set("cookie", request.cookies.toString());
        response = NextResponse.next({ request: { headers: reqHeaders } });
        for (const c of list) response.cookies.set(c.name, c.value, c.options);
      },
    },
  });
  const { data } = await supabase.auth.getUser();
  if (!data.user && !isPublic) {
    const to = new URL("/login", request.url);
    if (path !== "/") to.searchParams.set("next", path);
    return NextResponse.redirect(to);
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)"],
};
