-- ════════════════════════════════════════════════════════════════════════════
-- Rechazar las ofertas aceptadas deja el expediente en 'en_oferta'
--
-- Cuando el cliente rechazaba su última oferta aceptada, rechazar_oferta
-- pasaba el expediente a 'estimado'. Pero las ofertas siguen ahí (rechazadas)
-- y la pantalla le deja volver a elegir, mientras que adjudicar_ofertas solo
-- adjudica desde 'en_oferta' o 'adjudicado': el cliente quedaba bloqueado
-- («El expediente no está en un estado válido para adjudicar (estado actual:
-- estimado)») hasta que llegara una oferta nueva.
--
-- Ahora vuelve a 'en_oferta', como ya hacen eliminar_oferta_admin (al quitar
-- la oferta aceptada si quedan otras) y restaurar_oferta_admin. 'estimado'
-- queda para el expediente sin ninguna oferta viva.
--
-- Solo cambia el estado final; el resto de la función es la versión en
-- producción. CREATE OR REPLACE conserva los permisos (authenticated).
-- No hay expedientes atascados que corregir: ninguno estaba en 'estimado'
-- con ofertas vivas al escribir esta migración.
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261208d_rechazar_oferta_en_oferta_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

begin;

create or replace function public.rechazar_oferta(p_expediente_id uuid, p_oferta_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_rol text;
begin
  select rol into v_rol from public.perfil where id = auth.uid();

  if not exists (
    select 1 from public.expediente
    where id = p_expediente_id
      and (cliente_id = auth.uid() or v_rol in ('administrador', 'estimador'))
  ) then
    raise exception 'No autorizado: el expediente no existe o no le pertenece.';
  end if;

  if not exists (
    select 1 from public.oferta
    where id = p_oferta_id
      and expediente_id = p_expediente_id
      and estado = 'aceptada'
      and eliminada_en is null
  ) then
    raise exception 'La oferta no está en estado aceptada o no pertenece a este expediente.';
  end if;

  -- Un contrato firmado no se borra rechazando la oferta: se cancela.
  if exists (
    select 1 from public.contrato
    where oferta_id = p_oferta_id
      and estado in ('firmado', 'en_ejecucion', 'completado')
  ) then
    raise exception 'El contrato de esta oferta ya está firmado. Cancélalo desde Contratos.';
  end if;

  update public.oferta set estado = 'rechazada' where id = p_oferta_id;
  delete from public.contrato where oferta_id = p_oferta_id;

  -- Sin ninguna aceptada, el expediente vuelve a 'en_oferta': la oferta recién
  -- rechazada sigue viva y el cliente puede volver a elegir. adjudicar_ofertas
  -- no adjudica desde 'estimado'.
  if not exists (
    select 1 from public.oferta
    where expediente_id = p_expediente_id
      and estado = 'aceptada'
      and eliminada_en is null
  ) then
    update public.expediente set estado = 'en_oferta' where id = p_expediente_id;
  end if;
end;
$function$;

do $$
declare
  v_src text := (select prosrc from pg_proc where oid = 'public.rechazar_oferta(uuid,uuid)'::regprocedure);
begin
  if v_src not like '%set estado = ''en_oferta''%' or v_src like '%set estado = ''estimado''%' then
    raise exception 'rechazar_oferta no quedó con el estado final en_oferta';
  end if;
  if not has_function_privilege('authenticated', 'public.rechazar_oferta(uuid,uuid)', 'execute') then
    raise exception 'authenticated perdió el permiso de ejecutar rechazar_oferta';
  end if;
end;
$$;

commit;
