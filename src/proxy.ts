import { NextResponse, type NextRequest } from "next/server";

const PUBLIC = [/^\/login/, /^\/signup/, /^\/invite\//, /^\/pago\//, /^\/api\/(webhooks\/|health$|v1\/)/, /^\/legal/];

/**
 * Filtro rápido: sin cookie de sesión no se entra al panel.
 * La validación real de la sesión (BD), la empresa, el rol y el 2FA se hace en el servidor
 * en cada página y acción (src/server/auth.ts).
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const reqHeaders = new Headers(request.headers);
  reqHeaders.set("x-mb-path", path);
  const isPublic = PUBLIC.some((r) => r.test(path));
  const hasSession = !!request.cookies.get("mb_session")?.value;
  const devBypass = process.env.NODE_ENV !== "production" && !!process.env.DEV_AUTH_BYPASS_EMAIL;
  if (!isPublic && !hasSession && !devBypass) {
    const to = new URL("/login", request.url);
    if (path !== "/") to.searchParams.set("next", path);
    return NextResponse.redirect(to);
  }
  return NextResponse.next({ request: { headers: reqHeaders } });
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|webp|ico)$).*)"],
};
