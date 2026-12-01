import { MiddlewareHandler } from "hono";
import { Bindings } from "../../types/types";

/**
 * Acceso de administrador de los paneles /admin y /leads:
 * `Authorization: Bearer <LEADS_ADMIN_KEY>` (secreto del Worker).
 */

/** Compara dos secretos en tiempo constante (hash previo: longitudes iguales). */
export async function sameSecret(a: string, b: string) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  return (crypto.subtle as any).timingSafeEqual(ha, hb) as boolean;
}

export const requireAdmin: MiddlewareHandler<{ Bindings: Bindings }> = async (c, next) => {
  const expected = c.env.LEADS_ADMIN_KEY;
  if (!expected) {
    return c.json(
      { success: false, message: "Panel no configurado (falta LEADS_ADMIN_KEY)" },
      503
    );
  }
  const header = c.req.header("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token || !(await sameSecret(token, expected))) {
    return c.json({ success: false, message: "Clave incorrecta" }, 401);
  }
  await next();
};
