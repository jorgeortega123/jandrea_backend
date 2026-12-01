import { Context, Hono } from "hono";
import { Bindings } from "../types/types";
import { requireAdmin } from "../src/lib/adminAuth";

/**
 * Banners del carrusel principal de la home (jandrea.art). Se gestionan en
 * /admin → "Gestión de banners".
 *
 *   GET    /banners/active   público: los que se ven ahora (activos y dentro de fechas), en orden
 *   GET    /banners          admin: todos, en orden
 *   POST   /banners          admin: crear (se agrega al final)
 *   PATCH  /banners/:id      admin: editar (solo los campos enviados)
 *   PUT    /banners/order    admin: reordenar, body { ids: [...] } en el orden nuevo
 *   DELETE /banners/:id      admin: eliminar (la imagen queda en R2)
 *
 * Admin = `Authorization: Bearer <LEADS_ADMIN_KEY>` (src/lib/adminAuth.ts).
 *
 * Usa D1 directamente, sin Prisma: el hero de la home no debe depender del
 * motor de Prisma, que ya se quedó colgado en producción (11-nov-2026). Tabla
 * creada en migrations/migrationDb49new.sql; fechas guardadas como ISO 8601.
 */
const bannersRouter = new Hono<{ Bindings: Bindings }>();

interface BannerRow {
  id: string;
  title: string | null;
  alt: string;
  image: string;
  imageMobile: string | null;
  link: string | null;
  position: number;
  isActive: number;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const COLUMNS = `"id", "title", "alt", "image", "imageMobile", "link", "position", "isActive", "startsAt", "endsAt", "createdAt", "updatedAt"`;
const ORDER = `ORDER BY "position" ASC, "createdAt" ASC`;

const toBanner = (r: BannerRow) => ({ ...r, isActive: Boolean(r.isActive) });

// ─── Validación ──────────────────────────────────────────────────────────────

const MAX_URL = 600;

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const ok = <T,>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (error: string): Parsed<never> => ({ ok: false, error });

const text = (v: unknown, max: number) =>
  typeof v === "string" ? v.trim().replace(/\s+/g, " ").slice(0, max) : "";

/** URL absoluta http(s) de una imagen. */
function parseImage(v: unknown, label: string, required: boolean): Parsed<string | null> {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return required ? fail(`Falta la ${label}`) : ok(null);
  if (s.length > MAX_URL) return fail(`La URL de la ${label} es demasiado larga`);
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    return ok(u.toString());
  } catch {
    return fail(`La ${label} debe ser una URL https://…`);
  }
}

/** Ruta interna ("/catalogo") o URL http(s). Vacío = banner sin enlace. */
function parseLink(v: unknown): Parsed<string | null> {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return ok(null);
  if (s.length > MAX_URL) return fail("El enlace es demasiado largo");
  if (s.startsWith("/") && !s.startsWith("//")) return ok(s);
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    return ok(u.toString());
  } catch {
    return fail('El enlace debe empezar con "/" (página de la tienda) o con https://');
  }
}

function parseDate(v: unknown, label: string): Parsed<string | null> {
  if (v === null || v === undefined || v === "") return ok(null);
  if (typeof v !== "string") return fail(`Fecha de ${label} no válida`);
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return fail(`Fecha de ${label} no válida`);
  return ok(d.toISOString());
}

type BannerInput = Partial<
  Pick<BannerRow, "title" | "alt" | "image" | "imageMobile" | "link" | "startsAt" | "endsAt"> & {
    isActive: boolean;
  }
>;

/**
 * Valida el cuerpo de POST (full) o PATCH (solo los campos presentes).
 * `current` = fila actual en un PATCH, para validar el rango de fechas.
 */
function parseInput(
  body: Record<string, unknown>,
  full: boolean,
  current?: BannerRow
): Parsed<BannerInput> {
  const out: BannerInput = {};
  const has = (k: string) => full || k in body;

  if (has("title")) out.title = text(body.title, 120) || null;
  if (has("alt")) {
    const alt = text(body.alt, 220);
    if (!alt) return fail("Escribe la descripción del banner (texto alternativo)");
    out.alt = alt;
  }
  if (has("image")) {
    const r = parseImage(body.image, "imagen", true);
    if (!r.ok) return r;
    out.image = r.value!;
  }
  if (has("imageMobile")) {
    const r = parseImage(body.imageMobile, "imagen para celular", false);
    if (!r.ok) return r;
    out.imageMobile = r.value;
  }
  if (has("link")) {
    const r = parseLink(body.link);
    if (!r.ok) return r;
    out.link = r.value;
  }
  if (has("isActive")) {
    if (full && body.isActive === undefined) out.isActive = true;
    else if (typeof body.isActive !== "boolean") return fail("Estado no válido");
    else out.isActive = body.isActive;
  }
  if (has("startsAt")) {
    const r = parseDate(body.startsAt, "inicio");
    if (!r.ok) return r;
    out.startsAt = r.value;
  }
  if (has("endsAt")) {
    const r = parseDate(body.endsAt, "fin");
    if (!r.ok) return r;
    out.endsAt = r.value;
  }

  const startsAt = "startsAt" in out ? out.startsAt : current?.startsAt ?? null;
  const endsAt = "endsAt" in out ? out.endsAt : current?.endsAt ?? null;
  if (startsAt && endsAt && endsAt <= startsAt) {
    return fail("La fecha de fin debe ser posterior a la de inicio");
  }
  return ok(out);
}

async function readJson(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** Errores de D1 → respuesta clara (la tabla falta si no se aplicó la migración). */
function dbError(c: Context, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  console.error("[banners]", c.req.method, c.req.path, message);
  if (/no such table/i.test(message)) {
    return c.json(
      {
        success: false,
        message: "Falta crear la tabla de banners (migrations/migrationDb49new.sql)",
      },
      503
    );
  }
  return c.json({ success: false, message: "Error de base de datos" }, 500);
}

const getRow = (db: D1Database, id: string) =>
  db.prepare(`SELECT ${COLUMNS} FROM "Banner" WHERE "id" = ?1`).bind(id).first<BannerRow>();

// ─── Público ─────────────────────────────────────────────────────────────────

bannersRouter.get("/active", async (c) => {
  try {
    const now = new Date().toISOString();
    const { results } = await c.env.DB.prepare(
      `SELECT "id", "alt", "image", "imageMobile", "link" FROM "Banner"
       WHERE "isActive" = 1
         AND ("startsAt" IS NULL OR "startsAt" <= ?1)
         AND ("endsAt" IS NULL OR "endsAt" > ?1)
       ${ORDER}`
    )
      .bind(now)
      .all<Pick<BannerRow, "id" | "alt" | "image" | "imageMobile" | "link">>();
    // Sin caché: un cambio en el panel se ve en la siguiente visita.
    c.header("Cache-Control", "no-cache");
    return c.json({ success: true, banners: results });
  } catch (error) {
    return dbError(c, error);
  }
});

// ─── Admin ───────────────────────────────────────────────────────────────────

bannersRouter.get("/", requireAdmin, async (c) => {
  try {
    const { results } = await c.env.DB.prepare(
      `SELECT ${COLUMNS} FROM "Banner" ${ORDER}`
    ).all<BannerRow>();
    c.header("Cache-Control", "private, no-store");
    return c.json({ success: true, banners: results.map(toBanner) });
  } catch (error) {
    return dbError(c, error);
  }
});

bannersRouter.post("/", requireAdmin, async (c) => {
  const body = await readJson(c);
  if (!body) return c.json({ success: false, message: "Cuerpo JSON no válido" }, 400);
  const parsed = parseInput(body, true);
  if (!parsed.ok) return c.json({ success: false, message: parsed.error }, 400);
  const d = parsed.value;

  try {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await c.env.DB.prepare(
      `INSERT INTO "Banner" (${COLUMNS})
       VALUES (?1, ?2, ?3, ?4, ?5, ?6,
               (SELECT COALESCE(MAX("position"), -1) + 1 FROM "Banner"),
               ?7, ?8, ?9, ?10, ?10)`
    )
      .bind(
        id,
        d.title ?? null,
        d.alt!,
        d.image!,
        d.imageMobile ?? null,
        d.link ?? null,
        d.isActive === false ? 0 : 1,
        d.startsAt ?? null,
        d.endsAt ?? null,
        now
      )
      .run();
    const row = await getRow(c.env.DB, id);
    return c.json({ success: true, banner: row && toBanner(row) }, 201);
  } catch (error) {
    return dbError(c, error);
  }
});

// Antes de "/:id" para que "order" no se tome como id.
bannersRouter.put("/order", requireAdmin, async (c) => {
  const body = await readJson(c);
  const ids = body?.ids;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > 200 ||
    !ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64) ||
    new Set(ids).size !== ids.length
  ) {
    return c.json({ success: false, message: "Lista de banners no válida" }, 400);
  }
  try {
    const now = new Date().toISOString();
    const stmt = c.env.DB.prepare(
      `UPDATE "Banner" SET "position" = ?1, "updatedAt" = ?2 WHERE "id" = ?3`
    );
    await c.env.DB.batch(ids.map((id, i) => stmt.bind(i, now, id)));
    return c.json({ success: true });
  } catch (error) {
    return dbError(c, error);
  }
});

bannersRouter.patch("/:id", requireAdmin, async (c) => {
  const id = c.req.param("id");
  const body = await readJson(c);
  if (!body) return c.json({ success: false, message: "Cuerpo JSON no válido" }, 400);

  try {
    const current = await getRow(c.env.DB, id);
    if (!current) return c.json({ success: false, message: "Banner no encontrado" }, 404);

    const parsed = parseInput(body, false, current);
    if (!parsed.ok) return c.json({ success: false, message: parsed.error }, 400);

    const fields = Object.entries(parsed.value);
    if (fields.length > 0) {
      const sets = fields.map(([k], i) => `"${k}" = ?${i + 1}`);
      const values = fields.map(([k, v]) => (k === "isActive" ? (v ? 1 : 0) : v));
      const n = fields.length;
      await c.env.DB.prepare(
        `UPDATE "Banner" SET ${sets.join(", ")}, "updatedAt" = ?${n + 1} WHERE "id" = ?${n + 2}`
      )
        .bind(...values, new Date().toISOString(), id)
        .run();
    }
    const row = await getRow(c.env.DB, id);
    return c.json({ success: true, banner: row && toBanner(row) });
  } catch (error) {
    return dbError(c, error);
  }
});

bannersRouter.delete("/:id", requireAdmin, async (c) => {
  try {
    const { meta } = await c.env.DB.prepare(`DELETE FROM "Banner" WHERE "id" = ?1`)
      .bind(c.req.param("id"))
      .run();
    if (!meta.changes) return c.json({ success: false, message: "Banner no encontrado" }, 404);
    return c.json({ success: true });
  } catch (error) {
    return dbError(c, error);
  }
});

export default bannersRouter;
