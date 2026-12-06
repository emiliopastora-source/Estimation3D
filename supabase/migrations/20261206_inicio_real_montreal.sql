-- ════════════════════════════════════════════════════════════════════════════
-- Inicio real de la obra: hora de Montreal y reporte más antiguo
--
-- Problema (verificado en producción el 2026-12-06):
--   fn_reporte_actualiza_seguimiento fijaba
--     fecha_inicio_real = coalesce(fecha_inicio_real, NEW.fecha::timestamptz + NEW.hora_inicio)
--   La base trabaja en UTC: `fecha::timestamptz` es la medianoche UTC, así que
--   un reporte de las 07:00 en Montreal quedaba como 07:00 UTC (las 02:00 o las
--   03:00 en Montreal). Las 3 obras con inicio real estaban así.
--   Además, el COALESCE dejaba fijo el primer reporte GUARDADO: un reporte con
--   fecha anterior, añadido después, no movía el inicio (obra a278c79a: inicio
--   14 oct, reporte del 12 oct).
--
-- Regla nueva (decisión de producto, 2026-12-06): el inicio real es la fecha y
-- la hora del reporte diario MÁS ANTIGUO, en hora de Montreal. Se recalcula al
-- crear, corregir o borrar reportes. Si se borran todos, se conserva el último
-- valor: la obra ya empezó y su estado no vuelve a «no iniciada».
--
-- 1. fn_reporte_actualiza_seguimiento (insert / update de un reporte).
-- 2. fn_reporte_delete_recalcular (borrado de un reporte). Se creó a mano en
--    producción; su definición anterior está en el rollback.
-- 3. Respaldo de los valores actuales en respaldo.seguimiento_inicio_real_20261206
--    (esquema fuera de la API) y corrección de los datos existentes, sin tocar
--    seguimiento_obra.actualizado_en: una corrección no es actividad de la obra.
-- 4. Comprobación: si alguna obra no queda con el reporte más antiguo, se
--    aborta la transacción entera.
--
-- Orden de despliegue: esta migración, luego la función asistente-ia (deja de
-- recortar la fecha) y luego el frontend (seguimiento de obra).
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261206_inicio_real_montreal_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. Crear o corregir un reporte ──────────────────────────────────────────
-- reporte_diario.fecha es date y hora_inicio time (NOT NULL): su suma es la
-- hora local de Montreal sin zona; AT TIME ZONE la convierte en el instante real.

create or replace function public.fn_reporte_actualiza_seguimiento()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
begin
  update seguimiento_obra
     set fecha_inicio_real = coalesce(
           (select (min(r.fecha + r.hora_inicio)) at time zone 'America/Montreal'
              from reporte_diario r
             where r.seguimiento_id = new.seguimiento_id),
           fecha_inicio_real),
         estado            = case when estado = 'no_iniciado'
                                  then 'en_progreso'::estado_seguimiento
                                  else estado end,
         fase_actual_id    = coalesce(new.fase_id, fase_actual_id)
   where id = new.seguimiento_id;

  perform recalcular_avance_seguimiento(new.seguimiento_id);
  return new;
end;
$function$;


-- ── 2. Borrar un reporte ────────────────────────────────────────────────────
-- Si quedan reportes, el inicio pasa al más antiguo de los que quedan. Sin
-- reportes, no se toca.

create or replace function public.fn_reporte_delete_recalcular()
 returns trigger
 language plpgsql
 set search_path to 'public', 'pg_temp'
as $function$
begin
  update seguimiento_obra s
     set fecha_inicio_real = r.inicio
    from (select (min(fecha + hora_inicio)) at time zone 'America/Montreal' as inicio
            from reporte_diario
           where seguimiento_id = old.seguimiento_id) r
   where s.id = old.seguimiento_id
     and r.inicio is not null
     and s.fecha_inicio_real is distinct from r.inicio;

  perform recalcular_avance_seguimiento(old.seguimiento_id);
  return old;
end;
$function$;


-- ── 3. Respaldo y corrección de los datos ───────────────────────────────────

create schema if not exists respaldo;
revoke all on schema respaldo from public, anon, authenticated;

create table if not exists respaldo.seguimiento_inicio_real_20261206 (
  seguimiento_id    uuid primary key,
  fecha_inicio_real timestamptz,
  respaldado_en     timestamptz not null default now()
);

-- Volver a aplicar la migración no pisa el respaldo original.
insert into respaldo.seguimiento_inicio_real_20261206 (seguimiento_id, fecha_inicio_real)
select id, fecha_inicio_real
  from public.seguimiento_obra
 where fecha_inicio_real is not null
on conflict (seguimiento_id) do nothing;

-- set_actualizado_en se apaga solo durante esta corrección (dentro de la
-- transacción: si algo falla, vuelve a quedar como estaba).
alter table public.seguimiento_obra disable trigger trg_seguimiento_upd;

update public.seguimiento_obra s
   set fecha_inicio_real = r.inicio
  from (select seguimiento_id,
               (min(fecha + hora_inicio)) at time zone 'America/Montreal' as inicio
          from public.reporte_diario
         group by seguimiento_id) r
 where r.seguimiento_id = s.id
   and s.fecha_inicio_real is distinct from r.inicio;

alter table public.seguimiento_obra enable trigger trg_seguimiento_upd;


-- ── 4. Comprobación ─────────────────────────────────────────────────────────

do $$
declare
  v_mal int;
begin
  select count(*) into v_mal
    from public.seguimiento_obra s
    join (select seguimiento_id,
                 (min(fecha + hora_inicio)) at time zone 'America/Montreal' as inicio
            from public.reporte_diario
           group by seguimiento_id) r on r.seguimiento_id = s.id
   where s.fecha_inicio_real is distinct from r.inicio;

  if v_mal > 0 then
    raise exception 'Quedan % obras cuyo inicio real no es su reporte más antiguo.', v_mal;
  end if;
end;
$$;

commit;
