-- Estadísticas de salas: distingue cómo se eligió una sala en el tótem (con un clic en el mapa o con el buscador)
-- para contar cuántas veces se consulta cada una. Las filas que ya existen quedan con "origen" vacío: son las
-- búsquedas que se registran mientras se escribe y no cuentan como una sala elegida.
-- Se puede ejecutar más de una vez sin error.

DO $$ BEGIN
    CREATE TYPE "OrigenConsulta" AS ENUM ('MAPA', 'BUSCADOR');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "registro_consulta" ADD COLUMN IF NOT EXISTS "origen" "OrigenConsulta";

CREATE INDEX IF NOT EXISTS "registro_consulta_origen_creado_en_idx" ON "registro_consulta" ("origen", "creado_en");
CREATE INDEX IF NOT EXISTS "registro_consulta_espacio_id_creado_en_idx" ON "registro_consulta" ("espacio_id", "creado_en");

COMMENT ON COLUMN "registro_consulta"."origen" IS 'Cómo se eligió la sala en el tótem: MAPA (clic en el plano) o BUSCADOR. Vacío en las búsquedas que se registran mientras se escribe.';

-- Permiso para ver las estadísticas en el panel, concedido al rol Administrador si ya existe.
INSERT INTO "permiso" ("codigo", "descripcion")
VALUES ('estadistica.ver', 'Ver las estadísticas de uso del tótem (salas más consultadas).')
ON CONFLICT ("codigo") DO NOTHING;

INSERT INTO "rol_permiso" ("rol_id", "permiso_id")
SELECT r."id", p."id" FROM "rol" r, "permiso" p
WHERE r."nombre" = 'Administrador' AND p."codigo" = 'estadistica.ver'
ON CONFLICT DO NOTHING;
