import { Context, Hono } from "hono";
import { Bindings } from "../types/types";
import { requireAdmin } from "../src/lib/adminAuth";
import * as store from "../src/blog/store";
import * as service from "../src/blog/service";

/**
 * Blog de jandrea.art (/blog). Los artículos se escriben con Claude (conector
 * MCP, src/mcp) o desde /admin → Blog, y se publican cuando pasan el control
 * de calidad (src/blog/validate.ts).
 *
 *   GET    /articles                  público: publicados (resumen, para /blog y el sitemap)
 *   GET    /articles/full             público: publicados completos (para el build estático)
 *   GET    /articles/slug/:slug       público: uno publicado
 *   GET    /articles/admin            admin: todos (borradores primero)
 *   GET    /articles/admin/:id        admin: uno + informe de calidad
 *   POST   /articles/admin            admin: crear borrador
 *   PATCH  /articles/admin/:id        admin: editar (solo los campos enviados)
 *   POST   /articles/admin/:id/publish     admin: publicar (si no hay errores) + build del sitio
 *   POST   /articles/admin/:id/unpublish   admin: volver a borrador + build del sitio
 *   DELETE /articles/admin/:id        admin: eliminar
 *   POST   /articles/admin/rebuild    admin: pedir un build nuevo del sitio
 *
 * Admin = `Authorization: Bearer <LEADS_ADMIN_KEY>` (src/lib/adminAuth.ts).
 * Tablas en migrations/migrationDb50new.sql (D1 directo, sin Prisma).
 */
const articlesRouter = new Hono<{ Bindings: Bindings }>();

const summary = (a: store.Article) => ({
  slug: a.slug,
  title: a.title,
  excerpt: a.excerpt,
  category: a.category,
  keyword: a.keyword,
  coverImage: a.coverImage,
  coverAlt: a.coverAlt,
  wordCount: a.wordCount,
  publishedAt: a.publishedAt,
  updatedAt: a.updatedAt,
});

/** Lo público nunca lleva las notas internas. */
const publicArticle = (a: store.Article) => {
  const { notes: _notes, createdBy: _by, ...rest } = a;
  return rest;
};

const respond = (c: Context, r: service.Result) =>
  c.json(
    {
      success: r.ok,
      message: r.message,
      article: r.article,
      report: r.report,
      deploy: r.deploy,
    },
    r.status as 200
  );

async function body(c: Context): Promise<Record<string, unknown> | null> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

// ─── Público ─────────────────────────────────────────────────────────────────

articlesRouter.get("/", async (c) => {
  const list = await store.listArticles(c.env.DB, { publishedOnly: true });
  c.header("Cache-Control", "public, max-age=60");
  return c.json({ success: true, articles: list.map(summary) });
});

articlesRouter.get("/full", async (c) => {
  const list = await store.listArticles(c.env.DB, { publishedOnly: true });
  c.header("Cache-Control", "no-store");
  return c.json({ success: true, articles: list.map(publicArticle) });
});

articlesRouter.get("/slug/:slug", async (c) => {
  const a = await store.getArticle(c.env.DB, c.req.param("slug"));
  if (!a || a.status !== "published") return c.json({ success: false, message: "No encontrado" }, 404);
  return c.json({ success: true, article: publicArticle(a) });
});

// ─── Admin ───────────────────────────────────────────────────────────────────

articlesRouter.use("/admin", requireAdmin);
articlesRouter.use("/admin/*", requireAdmin);

articlesRouter.get("/admin", async (c) => {
  const list = await store.listArticles(c.env.DB, { publishedOnly: false });
  return c.json({
    success: true,
    articles: list.map((a) => ({ id: a.id, status: a.status, createdBy: a.createdBy, ...summary(a) })),
  });
});

articlesRouter.post("/admin/rebuild", async (c) => {
  const deploy = await service.triggerDeploy(c.env, "manual desde /admin");
  return c.json({ success: true, deploy });
});

articlesRouter.get("/admin/:id", async (c) => {
  const r = await service.checkArticle(c.env, c.req.param("id"), { origin: service.apiOrigin(c.env, c.req.url) });
  return respond(c, r);
});

articlesRouter.post("/admin", async (c) => {
  const b = await body(c);
  if (!b) return c.json({ success: false, message: "Cuerpo JSON inválido" }, 400);
  const r = await service.createArticle(c.env, b, {
    origin: service.apiOrigin(c.env, c.req.url),
    createdBy: "admin",
  });
  return respond(c, r);
});

articlesRouter.patch("/admin/:id", async (c) => {
  const b = await body(c);
  if (!b) return c.json({ success: false, message: "Cuerpo JSON inválido" }, 400);
  const r = await service.updateArticle(c.env, c.req.param("id"), b, { origin: service.apiOrigin(c.env, c.req.url) });
  return respond(c, r);
});

articlesRouter.post("/admin/:id/publish", async (c) => {
  const r = await service.publishArticle(c.env, c.req.param("id"), { origin: service.apiOrigin(c.env, c.req.url) });
  return respond(c, r);
});

articlesRouter.post("/admin/:id/unpublish", async (c) => {
  return respond(c, await service.unpublishArticle(c.env, c.req.param("id")));
});

articlesRouter.delete("/admin/:id", async (c) => {
  const a = await store.getArticle(c.env.DB, c.req.param("id"));
  if (!a) return c.json({ success: false, message: "Artículo no encontrado" }, 404);
  await store.deleteArticle(c.env.DB, a.id);
  const deploy = a.status === "published" ? await service.triggerDeploy(c.env, `eliminado: ${a.slug}`) : undefined;
  return c.json({ success: true, deploy });
});

export default articlesRouter;
