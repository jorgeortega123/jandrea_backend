import { Hono } from "hono";
import { Bindings } from "../types/types";
import { requireAdmin } from "../src/lib/adminAuth";
import * as store from "../src/blog/store";
import { apiOrigin } from "../src/blog/service";

/**
 * Biblioteca de fotos reales para el blog (taller, trabajos entregados). Las
 * fotos viven en R2 (MY_BUCKET, claves "blog-<id>.<ext>") y su descripción en
 * la tabla BlogPhoto (migrations/migrationDb50new.sql).
 *
 *   GET    /blog-photos/file/:key   público: el archivo (caché larga; la clave no cambia)
 *   GET    /blog-photos             admin: todas, también las no aprobadas
 *   POST   /blog-photos             admin: subir (multipart: file, alt, tags, approved, notes, source, takenAt, width, height)
 *   PATCH  /blog-photos/:id         admin: alt, tags, approved, notes
 *   DELETE /blog-photos/:id         admin: borra la fila y el archivo
 *
 * Una foto con approved = 0 (caras de clientes, menores, nombres completos) no
 * se ofrece a Claude ni pasa el control de calidad hasta que el dueño la aprueba.
 */
const blogPhotosRouter = new Hono<{ Bindings: Bindings }>();

const MAX_BYTES = 8 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

blogPhotosRouter.get("/file/:key", async (c) => {
  const key = c.req.param("key");
  if (!/^blog-[a-z0-9-]+\.(jpg|png|webp)$/.test(key)) return c.json({ error: "No encontrada" }, 404);
  const obj = await c.env.MY_BUCKET.get(key);
  if (!obj) return c.json({ error: "No encontrada" }, 404);
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType || "image/jpeg",
      "Cache-Control": "public, max-age=31536000, immutable",
      ETag: obj.httpEtag,
    },
  });
});

blogPhotosRouter.use("/", requireAdmin);
blogPhotosRouter.use("/:id", requireAdmin);

blogPhotosRouter.get("/", async (c) => {
  return c.json({ success: true, photos: await store.listPhotos(c.env.DB, { approvedOnly: false }) });
});

const parseTags = (v: unknown) =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [])
    .map((t) => String(t).trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 20);

const intOrNull = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

blogPhotosRouter.post("/", async (c) => {
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!form || !(file instanceof File)) return c.json({ success: false, message: "Falta el archivo (campo file)" }, 400);
  const ext = TYPES[file.type];
  if (!ext) return c.json({ success: false, message: "Formato no admitido (JPG, PNG o WebP)" }, 400);
  if (file.size > MAX_BYTES) return c.json({ success: false, message: "La foto pesa más de 8 MB" }, 400);
  const alt = String(form.get("alt") || "").trim().replace(/\s+/g, " ").slice(0, 300);
  if (alt.length < 10) return c.json({ success: false, message: "Escribe una descripción de la foto (mínimo 10 caracteres)" }, 400);

  const id = `foto_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const key = `blog-${id.replace(/_/g, "-")}.${ext}`;
  await c.env.MY_BUCKET.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } });

  const approvedRaw = form.get("approved");
  const photo = {
    id,
    url: `${apiOrigin(c.env, c.req.url)}/blog-photos/file/${key}`,
    r2Key: key,
    width: intOrNull(form.get("width")),
    height: intOrNull(form.get("height")),
    alt,
    tags: parseTags(form.get("tags")),
    approved: approvedRaw === null ? true : ["1", "true", "si", "sí"].includes(String(approvedRaw).toLowerCase()),
    notes: String(form.get("notes") || "").trim().slice(0, 1000) || null,
    source: String(form.get("source") || "").trim().slice(0, 200) || null,
    takenAt: String(form.get("takenAt") || "").trim().slice(0, 40) || null,
  };
  await store.insertPhoto(c.env.DB, photo);
  return c.json({ success: true, photo: await store.getPhoto(c.env.DB, id) }, 201);
});

blogPhotosRouter.patch("/:id", async (c) => {
  const b = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!b) return c.json({ success: false, message: "Cuerpo JSON inválido" }, 400);
  const patch: Parameters<typeof store.updatePhoto>[2] = {};
  if (typeof b.alt === "string") {
    const alt = b.alt.trim().replace(/\s+/g, " ").slice(0, 300);
    if (alt.length < 10) return c.json({ success: false, message: "La descripción necesita al menos 10 caracteres" }, 400);
    patch.alt = alt;
  }
  if ("tags" in b) patch.tags = parseTags(b.tags);
  if (typeof b.approved === "boolean") patch.approved = b.approved;
  if ("notes" in b) patch.notes = typeof b.notes === "string" && b.notes.trim() ? b.notes.trim().slice(0, 1000) : null;
  const photo = await store.updatePhoto(c.env.DB, c.req.param("id"), patch);
  if (!photo) return c.json({ success: false, message: "Foto no encontrada" }, 404);
  return c.json({ success: true, photo });
});

blogPhotosRouter.delete("/:id", async (c) => {
  const photo = await store.getPhoto(c.env.DB, c.req.param("id"));
  if (!photo) return c.json({ success: false, message: "Foto no encontrada" }, 404);
  const used = await c.env.DB.prepare(`SELECT "slug" FROM "Article" WHERE "body" LIKE ?1 OR "coverImage" = ?2 LIMIT 1`)
    .bind(`%${photo.url}%`, photo.url)
    .first<{ slug: string }>();
  if (used) {
    return c.json({ success: false, message: `La usa el artículo "${used.slug}": quítala de ahí antes de borrarla.` }, 409);
  }
  if (photo.r2Key) await c.env.MY_BUCKET.delete(photo.r2Key);
  await store.deletePhoto(c.env.DB, photo.id);
  return c.json({ success: true });
});

export default blogPhotosRouter;
