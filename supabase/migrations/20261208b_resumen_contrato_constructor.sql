-- ════════════════════════════════════════════════════════════════════════════
-- resumen_expediente: el contrato del constructor cuenta como PDF del contrato
--
-- Desde 20261208_archivo_contrato_oferta, el constructor adjunta su contrato a
-- la oferta (archivo.es_contrato) y, si lo trae, ESE es el contrato: al
-- adjudicar ya no se genera el PDF de la plataforma y contrato.url_pdf queda
-- vacío. resumen_expediente calculaba tiene_pdf = url_pdf is not null, así que
-- esos contratos, sin firmar, saldrían con el faltante «pdf_contrato»
-- (responsable: administrador), que no es cierto.
--
-- Cambio único: tiene_pdf también es cierto si la oferta del contrato trae el
-- contrato del constructor. El resto de la función es la definición viva en
-- producción el 2026-12-08 (pg_get_functiondef), sin tocar.
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261208b_resumen_contrato_constructor_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

begin;

CREATE OR REPLACE FUNCTION public.resumen_expediente(p_expediente_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_uid        uuid := auth.uid();
  v_rol        text;
  e            record;
  v_contratos  jsonb := '[]'::jsonb;
  v_faltantes  jsonb := '[]'::jsonb;
  v_accion     jsonb;
  v_ofertas    jsonb;
  v_estim      jsonb;
  v_tareas     jsonb;
  v_imprev     jsonb;
  v_fichas     jsonb;
  v_senales    int;
  r            record;
  v_cod        text;
  v_resp_rol   text;
  v_resp_id    uuid;
  v_prio       int;
  v_best_prio  int := 99;
begin
  v_rol := public.fn_rol_en_expediente(p_expediente_id);
  if v_rol is null then
    raise exception 'Expediente no encontrado o sin acceso.' using errcode = '42501';
  end if;

  select x.id, x.numero, x.estado::text as estado, x.estado_anterior::text as estado_anterior,
         x.servicio_id, x.cliente_id, x.estimador_id, x.fecha_visita, x.archivado_en,
         s.nombre_es, s.nombre_fr, s.nombre_en
    into e
  from public.expediente x
  join public.servicio s on s.id = x.servicio_id
  where x.id = p_expediente_id;

  -- Estimación (rango de referencia; las notas internas no salen de aquí).
  select jsonb_build_object(
           'costo_min', es.costo_estimado, 'costo_max', es.costo_estimado_max,
           'fecha_visita_real', es.fecha_visita_real,
           'estimador_id', es.estimador_id)
    into v_estim
  from public.estimacion es where es.expediente_id = p_expediente_id;

  -- Ofertas: el constructor solo cuenta las ajenas.
  select jsonb_build_object(
           'total',      count(*) filter (where o.eliminada_en is null),
           'pendientes', count(*) filter (where o.eliminada_en is null and o.estado = 'pendiente'),
           'aceptadas',  count(*) filter (where o.eliminada_en is null and o.estado = 'aceptada'),
           'mia',        case when v_rol = 'constructor' then (
                           select jsonb_build_object('id', m.id, 'estado', m.estado, 'precio', m.precio,
                                                     'fecha_inicio_propuesta', m.fecha_inicio)
                           from public.oferta m
                           where m.expediente_id = p_expediente_id and m.constructor_id = v_uid
                             and m.eliminada_en is null
                           order by m.creado_en desc limit 1) end)
    into v_ofertas
  from public.oferta o where o.expediente_id = p_expediente_id;

  -- Contratos visibles (el constructor, solo el suyo) con su oferta y su obra.
  for r in
    select c.id, c.estado::text as estado, c.precio_final, c.generado_en, c.firmado_en,
           -- El contrato del constructor (archivo de su oferta) también es el PDF
           -- del contrato: con él no se genera otro y url_pdf queda vacío.
           (c.url_pdf is not null
            or exists (select 1 from public.archivo a
                        where a.oferta_id = c.oferta_id and a.es_contrato)) as tiene_pdf, c.constructor_id,
           o.id as oferta_id, o.fecha_inicio as fecha_propuesta,
           o.plazo_semanas_min, o.plazo_semanas_max, o.garantia_anos,
           coalesce(nullif(pc.compania_nombre, ''), public.fn_nombre_perfil(c.constructor_id)) as constructor_nombre,
           s.id as seg_id, s.estado::text as seg_estado, s.porcentaje_avance,
           s.fecha_inicio_confirmada, s.fecha_inicio_real, s.fecha_fin_real,
           (select count(*) from public.reporte_diario rd where rd.seguimiento_id = s.id) as n_reportes,
           (select max(rd.fecha) from public.reporte_diario rd where rd.seguimiento_id = s.id) as ultimo_reporte
    from public.contrato c
    join public.oferta o on o.id = c.oferta_id
    left join public.perfil pc on pc.id = c.constructor_id
    left join public.seguimiento_obra s on s.contrato_id = c.id
    where c.expediente_id = p_expediente_id
      and c.estado <> 'cancelado'
      and (v_rol <> 'constructor' or c.constructor_id = v_uid)
    order by c.generado_en, c.id
  loop
    -- Próxima acción del contrato y quién la tiene.
    v_cod := null; v_resp_rol := null; v_resp_id := null; v_prio := 99;
    if r.estado = 'generado' then
      v_cod := 'firmar_contrato'; v_resp_rol := 'cliente'; v_resp_id := e.cliente_id; v_prio := 1;
      if not r.tiene_pdf then
        v_faltantes := v_faltantes || jsonb_build_object(
          'codigo', 'pdf_contrato', 'contrato_id', r.id, 'responsable_rol', 'administrador');
      end if;
      v_faltantes := v_faltantes || jsonb_build_object(
        'codigo', 'firma_cliente', 'contrato_id', r.id, 'responsable_rol', 'cliente',
        'responsable_id', e.cliente_id, 'responsable_nombre', public.fn_nombre_perfil(e.cliente_id));
    elsif r.estado = 'firmado' or (r.estado = 'en_ejecucion' and r.seg_estado = 'no_iniciado') then
      v_cod := 'primer_reporte'; v_resp_rol := 'constructor'; v_resp_id := r.constructor_id; v_prio := 2;
      if r.fecha_inicio_confirmada is null then
        v_faltantes := v_faltantes || jsonb_build_object(
          'codigo', 'fecha_inicio_confirmada', 'contrato_id', r.id, 'responsable_rol', 'constructor',
          'responsable_id', r.constructor_id, 'responsable_nombre', r.constructor_nombre);
      end if;
      v_faltantes := v_faltantes || jsonb_build_object(
        'codigo', 'primer_reporte', 'contrato_id', r.id, 'responsable_rol', 'constructor',
        'responsable_id', r.constructor_id, 'responsable_nombre', r.constructor_nombre);
    elsif r.estado = 'en_ejecucion' and r.seg_estado = 'completado' then
      v_cod := 'cerrar_contrato'; v_resp_rol := 'administrador'; v_prio := 3;
      v_faltantes := v_faltantes || jsonb_build_object(
        'codigo', 'cierre_contrato', 'contrato_id', r.id, 'responsable_rol', 'administrador');
    elsif r.seg_estado = 'pausado' then
      v_cod := 'reanudar_obra'; v_resp_rol := 'administrador'; v_prio := 4;
    elsif r.estado = 'en_ejecucion' then
      v_cod := 'reportar_avance'; v_resp_rol := 'constructor'; v_resp_id := r.constructor_id; v_prio := 5;
    elsif r.estado = 'completado' then
      v_cod := 'cerrado'; v_prio := 9;
    end if;

    v_contratos := v_contratos || jsonb_build_object(
      'id', r.id, 'estado', r.estado, 'precio_final', r.precio_final,
      'generado_en', r.generado_en, 'firmado_en', r.firmado_en, 'tiene_pdf', r.tiene_pdf,
      'constructor_id', r.constructor_id, 'constructor_nombre', r.constructor_nombre,
      'oferta', jsonb_build_object('id', r.oferta_id, 'fecha_inicio_propuesta', r.fecha_propuesta,
                                   'plazo_min', r.plazo_semanas_min, 'plazo_max', r.plazo_semanas_max,
                                   'garantia_anos', r.garantia_anos),
      'obra', case when r.seg_id is null then null else jsonb_build_object(
                'id', r.seg_id, 'estado', r.seg_estado, 'porcentaje', r.porcentaje_avance,
                'fecha_inicio_confirmada', r.fecha_inicio_confirmada,
                'fecha_inicio_real', r.fecha_inicio_real, 'fecha_fin_real', r.fecha_fin_real,
                'reportes', r.n_reportes, 'ultimo_reporte', r.ultimo_reporte) end,
      'proxima_accion', case when v_cod is null then null else jsonb_build_object(
                'codigo', v_cod, 'responsable_rol', v_resp_rol, 'responsable_id', v_resp_id) end);

    if v_cod is not null and v_prio < v_best_prio then
      v_best_prio := v_prio;
      v_accion := jsonb_build_object('codigo', v_cod, 'responsable_rol', v_resp_rol,
                                     'responsable_id', v_resp_id, 'contrato_id', r.id);
    end if;
  end loop;

  -- Próxima acción del expediente cuando aún no hay contratos (o todos cerrados).
  if e.estado = 'archivado' then
    v_accion := jsonb_build_object('codigo', 'archivado', 'responsable_rol', 'administrador');
  elsif e.estado = 'cancelado' then
    v_accion := jsonb_build_object('codigo', 'cancelado');
  elsif v_accion is null or v_accion->>'codigo' = 'cerrado' then
    v_accion := case
      -- Constructor cuya oferta no se eligió: no tiene nada pendiente aquí.
      when v_rol = 'constructor' and e.estado in ('adjudicado', 'contratado') then
        jsonb_build_object('codigo', 'oferta_no_elegida')
      when e.estado = 'nuevo' and e.estimador_id is null then
        jsonb_build_object('codigo', 'tomar_expediente', 'responsable_rol', 'estimador')
      when e.estado in ('nuevo', 'en_estimacion') then
        jsonb_build_object('codigo', 'completar_estimacion', 'responsable_rol', 'estimador',
                           'responsable_id', e.estimador_id)
      when e.estado = 'estimado' or (e.estado = 'en_oferta' and coalesce((v_ofertas->>'pendientes')::int, 0) = 0) then
        jsonb_build_object('codigo', 'esperar_ofertas', 'responsable_rol', 'constructor')
      when e.estado = 'en_oferta' then
        jsonb_build_object('codigo', 'elegir_oferta', 'responsable_rol', 'cliente',
                           'responsable_id', e.cliente_id)
      else coalesce(v_accion, jsonb_build_object('codigo', 'cerrado'))
    end;
  end if;

  -- Nombre del responsable y si quien consulta puede actuar.
  if v_accion ? 'responsable_id' and v_accion->>'responsable_id' is not null then
    v_accion := v_accion || jsonb_build_object(
      'responsable_nombre', public.fn_nombre_perfil((v_accion->>'responsable_id')::uuid));
  end if;
  v_accion := v_accion || jsonb_build_object('puedo', coalesce(
    (v_rol = v_accion->>'responsable_rol'
       and (v_accion->>'responsable_id' is null or (v_accion->>'responsable_id')::uuid = v_uid))
    or (v_rol = 'administrador'
       and v_accion->>'codigo' in ('firmar_contrato', 'primer_reporte', 'reportar_avance',
                                   'cerrar_contrato', 'reanudar_obra', 'archivado')), false));

  -- Tareas abiertas que quien consulta puede ver.
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'tipo', t.tipo, 'estado', t.estado, 'contrato_id', t.contrato_id,
           'asignado_id', t.asignado_a, 'asignado_nombre', public.fn_nombre_perfil(t.asignado_a),
           'creado_por_nombre', public.fn_nombre_perfil(t.creado_por),
           'origen', t.origen, 'creado_en', t.creado_en) order by t.creado_en), '[]'::jsonb)
    into v_tareas
  from public.tarea_expediente t
  where t.expediente_id = p_expediente_id and t.estado = 'abierta'
    and (v_rol in ('administrador', 'estimador') or t.asignado_a = v_uid or t.creado_por = v_uid);

  -- Imprevistos del catálogo para el servicio y fichas normativas relacionadas.
  select coalesce(jsonb_agg(jsonb_build_object(
           'codigo', i.codigo, 'titulo_es', i.titulo_es, 'titulo_fr', i.titulo_fr, 'titulo_en', i.titulo_en,
           'requiere_aprobacion', i.requiere_aprobacion, 'ficha_codigo', i.ficha_codigo) order by i.orden), '[]'::jsonb)
    into v_imprev
  from public.imprevisto_catalogo i
  where i.activo and (i.servicio_id is null or i.servicio_id = e.servicio_id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'codigo', f.codigo, 'titulo_es', f.titulo_es, 'titulo_fr', f.titulo_fr, 'titulo_en', f.titulo_en)
           order by f.orden), '[]'::jsonb)
    into v_fichas
  from public.ficha_normativa f
  where f.activo and f.codigo in (
    select i.ficha_codigo from public.imprevisto_catalogo i
    where i.activo and i.ficha_codigo is not null
      and (i.servicio_id is null or i.servicio_id = e.servicio_id));

  -- Señales de imprevisto registradas por el asistente (solo equipo interno).
  if v_rol in ('administrador', 'estimador') then
    select count(*) into v_senales from public.asistente_evento ev
    where ev.expediente_id = p_expediente_id and not ev.resuelto
      and ev.tipo in ('candidato_imprevisto', 'imprevisto_anticipado', 'evidencia_incompleta_imprevisto');
  end if;

  return jsonb_build_object(
    'rol', v_rol,
    'expediente', jsonb_build_object(
      'id', e.id, 'numero', e.numero, 'estado', e.estado, 'estado_anterior', e.estado_anterior,
      'servicio_id', e.servicio_id,
      'servicio', jsonb_build_object('es', e.nombre_es, 'fr', e.nombre_fr, 'en', e.nombre_en),
      'fecha_visita', e.fecha_visita, 'archivado_en', e.archivado_en),
    'cliente', case when v_rol <> 'constructor' or jsonb_array_length(v_contratos) > 0
                    then jsonb_build_object('id', e.cliente_id, 'nombre', public.fn_nombre_perfil(e.cliente_id)) end,
    'estimador', case when e.estimador_id is not null
                      then jsonb_build_object('id', e.estimador_id, 'nombre', public.fn_nombre_perfil(e.estimador_id)) end,
    'estimacion', v_estim,
    'ofertas', v_ofertas,
    'contratos', v_contratos,
    'proxima_accion', v_accion,
    'faltantes', v_faltantes,
    'tareas', v_tareas,
    'imprevistos', v_imprev,
    'fichas', v_fichas,
    'senales_imprevisto', v_senales
  );
end;
$function$;

-- ── Comprobación ────────────────────────────────────────────────────────────
do $$
begin
  if position('a.es_contrato' in pg_get_functiondef('public.resumen_expediente(uuid)'::regprocedure)) = 0 then
    raise exception 'resumen_expediente no quedó actualizada';
  end if;
end;
$$;

commit;
