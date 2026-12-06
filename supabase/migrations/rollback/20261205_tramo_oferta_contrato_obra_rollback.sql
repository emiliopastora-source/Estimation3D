-- Rollback de 20261205_tramo_oferta_contrato_obra.sql
-- Devuelve adjudicar_ofertas a su versión anterior (borra y recrea los
-- contratos 'generado') y retira lo añadido. Las tablas nuevas se eliminan con
-- sus filas: exporta tarea_expediente y asistente_accion antes si hace falta.

begin;

drop trigger if exists trg_contrato_cierra_tareas on public.contrato;
drop function if exists public.fn_contrato_cierra_tareas();
drop function if exists public.asignar_verificacion_firma(uuid, text);
drop function if exists public.buscar_expedientes(text);
drop function if exists public.resumen_expediente(uuid);
drop function if exists public.fn_nombre_perfil(uuid);
drop function if exists public.fn_rol_en_expediente(uuid);
drop function if exists public.confirmar_fecha_inicio(uuid, date);
drop table if exists public.asistente_accion;
drop table if exists public.tarea_expediente;

alter table public.seguimiento_obra
  drop column if exists fecha_inicio_confirmada_en,
  drop column if exists fecha_inicio_confirmada_por,
  drop column if exists fecha_inicio_confirmada;

create or replace function public.adjudicar_ofertas(p_expediente_id uuid, p_ofertas uuid[])
returns table(id_contrato uuid, id_oferta uuid)
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_rol        text;
  v_estado     text;
  v_cliente_id uuid;
begin
  select rol into v_rol from public.perfil where id = auth.uid();

  select estado, cliente_id into v_estado, v_cliente_id
  from public.expediente
  where id = p_expediente_id
    and (cliente_id = auth.uid() or v_rol in ('administrador', 'estimador'));

  if not found then
    raise exception 'No autorizado: el expediente no existe o no le pertenece.';
  end if;

  if v_estado not in ('en_oferta', 'adjudicado') then
    raise exception 'El expediente no está en un estado válido para adjudicar (estado actual: %).', v_estado;
  end if;

  if array_length(p_ofertas, 1) is null then
    raise exception 'Selecciona al menos una oferta.';
  end if;

  if exists (
    select 1 from unnest(p_ofertas) as s(id)
    where not exists (
      select 1 from public.oferta o
      where o.id = s.id
        and o.expediente_id = p_expediente_id
        and o.eliminada_en is null
    )
  ) then
    raise exception 'Alguna oferta de la selección no pertenece a este expediente o está eliminada.';
  end if;

  if exists (
    select 1 from public.contrato
    where expediente_id = p_expediente_id
      and estado in ('firmado', 'en_ejecucion', 'completado')
  ) then
    raise exception 'Hay contratos firmados o en ejecución en este expediente. Cancélalos antes de volver a adjudicar.';
  end if;

  insert into public.oferta_auditoria (oferta_id, expediente_id, accion, actor_id, snapshot)
  select o.id, p_expediente_id,
         case when o.id = any(p_ofertas) then 'aceptada' else 'rechazada' end,
         auth.uid(), to_jsonb(o)
  from public.oferta o
  where o.expediente_id = p_expediente_id
    and o.eliminada_en is null
    and o.estado is distinct from (
      case when o.id = any(p_ofertas) then 'aceptada' else 'rechazada' end
    )::estado_oferta;

  update public.oferta o
  set estado = case when o.id = any(p_ofertas) then 'aceptada' else 'rechazada' end::estado_oferta
  where o.expediente_id = p_expediente_id
    and o.eliminada_en is null
    and o.estado is distinct from (
      case when o.id = any(p_ofertas) then 'aceptada' else 'rechazada' end
    )::estado_oferta;

  delete from public.contrato
  where expediente_id = p_expediente_id
    and estado in ('generado', 'cancelado');

  return query
  with nuevos as (
    insert into public.contrato (
      expediente_id, oferta_id, cliente_id, constructor_id,
      precio_final, garantia_anos, descripcion_trabajo, estado
    )
    select p_expediente_id, o.id, v_cliente_id, o.constructor_id,
           o.precio, o.garantia_anos, o.descripcion, 'generado'
    from public.oferta o
    where o.id = any(p_ofertas)
      and o.expediente_id = p_expediente_id
      and o.eliminada_en is null
    returning contrato.id as c_id, contrato.oferta_id as o_id
  )
  select n.c_id, n.o_id from nuevos n;

  update public.expediente set estado = 'adjudicado' where id = p_expediente_id;
end;
$$;

comment on function public.adjudicar_ofertas(uuid, uuid[]) is
  'Adjudica varias ofertas (un contrato por oferta), atómico. Administrador, estimador o el cliente del expediente.';

commit;
