-- ════════════════════════════════════════════════════════════════════════════
-- Rollback de 20261206_inicio_real_montreal.sql
--
-- 1. Las dos funciones de trigger vuelven a la definición que tenían en
--    producción el 2026-12-06 (leída con pg_get_functiondef antes de migrar).
-- 2. fecha_inicio_real vuelve a los valores guardados en
--    respaldo.seguimiento_inicio_real_20261206, sin tocar actualizado_en.
--    Las obras que empezaron después de aplicar la migración conservan su
--    valor (ya en hora de Montreal): no estaban en el respaldo.
-- 3. El respaldo se conserva. Cuando ya no haga falta:
--      drop table respaldo.seguimiento_inicio_real_20261206;
--      drop schema respaldo;   -- si queda vacío
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Funciones anteriores ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fn_reporte_actualiza_seguimiento()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE seguimiento_obra
     SET fecha_inicio_real = COALESCE(fecha_inicio_real,
                                      (NEW.fecha::timestamptz + NEW.hora_inicio)),
         estado            = CASE WHEN estado = 'no_iniciado'
                                  THEN 'en_progreso'::estado_seguimiento
                                  ELSE estado END,
         fase_actual_id    = COALESCE(NEW.fase_id, fase_actual_id)
   WHERE id = NEW.seguimiento_id;

  PERFORM recalcular_avance_seguimiento(NEW.seguimiento_id);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_reporte_delete_recalcular()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM recalcular_avance_seguimiento(OLD.seguimiento_id);
  RETURN OLD;
END;
$function$;

-- ── 2. Datos anteriores ─────────────────────────────────────────────────────

alter table public.seguimiento_obra disable trigger trg_seguimiento_upd;

update public.seguimiento_obra s
   set fecha_inicio_real = b.fecha_inicio_real
  from respaldo.seguimiento_inicio_real_20261206 b
 where b.seguimiento_id = s.id
   and s.fecha_inicio_real is distinct from b.fecha_inicio_real;

alter table public.seguimiento_obra enable trigger trg_seguimiento_upd;

commit;
