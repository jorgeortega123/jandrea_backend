-- Formulario /cotizar (botón "Cotizar" del header): solicitudes tipo COTIZACION.
-- Aplicar ANTES de desplegar el backend:
--   npx wrangler d1 execute jandrea --remote --file=migrations/migrationDb48new.sql

ALTER TABLE "Lead" ADD COLUMN "lineas" TEXT;
ALTER TABLE "Lead" ADD COLUMN "lineaOtra" TEXT;
ALTER TABLE "Lead" ADD COLUMN "canal" TEXT;
ALTER TABLE "Lead" ADD COLUMN "adjuntos" TEXT;
