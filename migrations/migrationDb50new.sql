-- Migración 50: blog de jandrea.art (artículos SEO) y biblioteca de fotos reales.
--
-- Article: un artículo de /blog/<slug>. El cuerpo es Markdown (subconjunto que
-- dibuja el frontend). Las listas (keywords, summary, faq, products, related)
-- se guardan como JSON. status: 'draft' | 'published'.
--
-- BlogPhoto: fotos reales del taller y de trabajos entregados (álbum de Google
-- Photos del dueño, subidas a R2). approved = 0: no se ofrece a Claude ni se
-- puede usar en artículos (caras de clientes, menores, nombres completos)
-- hasta que el dueño la apruebe en /admin.
--
-- Se aplica con:
--   npx wrangler d1 execute jandrea --remote --file=migrations/migrationDb50new.sql

CREATE TABLE IF NOT EXISTS "Article" (
  "id"           TEXT PRIMARY KEY NOT NULL,
  "slug"         TEXT NOT NULL,
  "status"       TEXT NOT NULL DEFAULT 'draft',
  "title"        TEXT NOT NULL,
  "seoTitle"     TEXT NOT NULL,
  "description"  TEXT NOT NULL,
  "excerpt"      TEXT NOT NULL,
  "keyword"      TEXT NOT NULL,
  "keywords"     TEXT NOT NULL DEFAULT '[]',
  "category"     TEXT NOT NULL DEFAULT 'ideas',
  "coverImage"   TEXT NOT NULL,
  "coverAlt"     TEXT NOT NULL,
  "summary"      TEXT NOT NULL DEFAULT '[]',
  "body"         TEXT NOT NULL,
  "faq"          TEXT NOT NULL DEFAULT '[]',
  "products"     TEXT NOT NULL DEFAULT '[]',
  "related"      TEXT NOT NULL DEFAULT '[]',
  "whatsappText" TEXT,
  "notes"        TEXT,
  "wordCount"    INTEGER NOT NULL DEFAULT 0,
  "createdBy"    TEXT,
  "publishedAt"  TEXT,
  "createdAt"    TEXT NOT NULL,
  "updatedAt"    TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "Article_slug_key" ON "Article" ("slug");
CREATE INDEX IF NOT EXISTS "Article_status_publishedAt_idx" ON "Article" ("status", "publishedAt");

CREATE TABLE IF NOT EXISTS "BlogPhoto" (
  "id"        TEXT PRIMARY KEY NOT NULL,
  "url"       TEXT NOT NULL,
  "r2Key"     TEXT,
  "width"     INTEGER,
  "height"    INTEGER,
  "alt"       TEXT NOT NULL,
  "tags"      TEXT NOT NULL DEFAULT '[]',
  "approved"  INTEGER NOT NULL DEFAULT 1,
  "notes"     TEXT,
  "source"    TEXT,
  "takenAt"   TEXT,
  "createdAt" TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS "BlogPhoto_approved_idx" ON "BlogPhoto" ("approved");
