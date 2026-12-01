-- Banners del carrusel de la home, gestionados en /admin → "Gestión de banners"
-- (routes/banners.tsx). Aplicar ANTES de desplegar el backend:
--   npx wrangler d1 execute jandrea --remote --file=migrations/migrationDb49new.sql
--
-- Fechas en ISO 8601 (las escribe la ruta, no CURRENT_TIMESTAMP).

CREATE TABLE IF NOT EXISTS "Banner" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "title" TEXT,
    "alt" TEXT NOT NULL,
    "image" TEXT NOT NULL,
    "imageMobile" TEXT,
    "link" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "startsAt" DATETIME,
    "endsAt" DATETIME,
    "createdAt" DATETIME NOT NULL,
    "updatedAt" DATETIME NOT NULL
);

CREATE INDEX IF NOT EXISTS "Banner_isActive_position_idx" ON "Banner"("isActive", "position");

-- Los 3 banners que estaban fijos en el código del frontend, para que la home
-- se vea igual hasta que se editen desde el panel.
INSERT OR IGNORE INTO "Banner" ("id", "title", "alt", "image", "imageMobile", "link", "position", "isActive", "startsAt", "endsAt", "createdAt", "updatedAt") VALUES
  ('banner-cajas', 'Cajas personalizadas',
   'Cajas 100 % personalizadas: diseña tus cajas a tu gusto (medidas, tapa, segmentos, laterales y dientes)',
   'https://api.jandrea.art/images/image/dbe2c806-4c5d-4719-9c24-af44715231fe', NULL, NULL, 0, 1, NULL, NULL,
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('banner-corte-laser', 'Corte láser por minuto',
   'Servicio de corte láser por minuto: solicítalo ahora',
   'https://api.jandrea.art/images/image/71f73ac8-e995-4784-b887-ffd983e0053b', NULL, NULL, 1, 1, NULL, NULL,
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('banner-cumbaya', 'Punto de venta Cumbayá',
   'Visítanos: punto de venta en el Estadio de Cumbayá',
   'https://api.jandrea.art/images/image/034e3867-a529-4402-bf4c-7f8dca398f67', NULL, NULL, 2, 1, NULL, NULL,
   strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
