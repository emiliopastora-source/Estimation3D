-- ════════════════════════════════════════════════════════════════════════════
-- Rollback de 20261208d_rechazar_oferta_en_oferta.sql
--
-- Devuelve rechazar_oferta a la versión anterior: al rechazar la última
-- aceptada, el expediente vuelve a 'estimado' (y el cliente no puede volver a
-- adjudicar hasta que llegue una oferta nueva).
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

  -- El expediente solo vuelve a 'estimado' si ya no queda ninguna aceptada.
  if not exists (
    select 1 from public.oferta
    where expediente_id = p_expediente_id
      and estado = 'aceptada'
      and eliminada_en is null
  ) then
    update public.expediente set estado = 'estimado' where id = p_expediente_id;
  end if;
end;
$function$;

commit;
