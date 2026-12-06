-- ════════════════════════════════════════════════════════════════════════════
-- Tramo oferta aceptada → contrato → inicio de obra
--
-- 1. adjudicar_ofertas: bloquea el expediente y es idempotente. Repetir la
--    misma selección (doble clic, dos pestañas, la pantalla y el asistente a
--    la vez) devuelve los contratos que ya existen. Cambiar la selección
--    conserva el contrato (id y PDF) de las ofertas que siguen elegidas.
--    Antes: cada llamada borraba los contratos 'generado' y creaba otros, de
--    modo que enlaces y PDF del contrato anterior quedaban huérfanos y, con
--    llamadas simultáneas, cada una devolvía un id distinto.
-- 2. seguimiento_obra.fecha_inicio_confirmada + confirmar_fecha_inicio():
--    la fecha acordada tras la firma, distinta de la propuesta en la oferta
--    (oferta.fecha_inicio) y de la real (fecha_inicio_real, la fija el primer
--    reporte diario).
-- 3. fn_rol_en_expediente(): con qué rol ve el usuario actual un expediente
--    (mismas reglas que el asistente y que las políticas RLS).
-- 4. resumen_expediente(): ficha común por expediente, adaptada al rol:
--    estimación, oferta elegida, contrato, obra, próxima acción, responsable,
--    faltantes, tareas, imprevistos del catálogo y fichas normativas.
-- 5. buscar_expedientes(): resuelve «el 4346» entre los expedientes visibles.
-- 6. tarea_expediente + asignar_verificacion_firma(): tarea idempotente
--    (una abierta por contrato y tipo) que se cierra sola al firmarse o
--    cancelarse el contrato.
-- 7. asistente_accion: registro de lo que el asistente consulta, propone y
--    ejecuta (quién, qué, resultado), con clave de idempotencia.
--
-- Aplicar con: supabase db query --linked -f <este archivo>
-- Rollback:    rollback/20261205_tramo_oferta_contrato_obra_rollback.sql
-- ════════════════════════════════════════════════════════════════════════════

begin;

-- ── 1. adjudicar_ofertas idempotente ────────────────────────────────────────

create or replace function public.adjudicar_ofertas(p_expediente_id uuid, p_ofertas uuid[])
returns table(id_contrato uuid, id_oferta uuid)
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_rol        text;
  v_estado     text;
  v_cliente_id uuid;
  v_sel        uuid[];
begin
  select rol into v_rol from public.perfil where id = auth.uid();

  -- Administrador / estimador, o el cliente del expediente. Un único mensaje
  -- para «no existe» y «no es tuyo»: no se revela si el expediente existe.
  -- FOR UPDATE: dos solicitudes a la vez se atienden una detrás de otra, y la
  -- segunda ve lo que dejó la primera.
  select estado, cliente_id into v_estado, v_cliente_id
  from public.expediente
  where id = p_expediente_id
    and (cliente_id = auth.uid() or v_rol in ('administrador', 'estimador'))
  for update;

  if not found then
    raise exception 'No autorizado: el expediente no existe o no le pertenece.';
  end if;

  if v_estado not in ('en_oferta', 'adjudicado') then
    raise exception 'El expediente no está en un estado válido para adjudicar (estado actual: %).', v_estado;
  end if;

  v_sel := array(select distinct s from unnest(p_ofertas) as s where s is not null);

  if coalesce(cardinality(v_sel), 0) = 0 then
    raise exception 'Selecciona al menos una oferta.';
  end if;

  if exists (
    select 1 from unnest(v_sel) as s(id)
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

  -- Misma selección que ya está adjudicada, con sus contratos pendientes de
  -- firma: no cambia nada y se devuelven los contratos existentes.
  if v_estado = 'adjudicado'
     and not exists (
       select 1 from unnest(v_sel) as s(id)
       where not exists (
         select 1 from public.oferta o
         join public.contrato c on c.oferta_id = o.id
         where o.id = s.id and o.estado = 'aceptada' and c.estado = 'generado'
       )
     )
     and not exists (
       select 1 from public.oferta o
       where o.expediente_id = p_expediente_id
         and o.eliminada_en is null
         and o.estado = 'aceptada'
         and not (o.id = any(v_sel))
     )
  then
    return query
      select c.id, c.oferta_id from public.contrato c
      where c.expediente_id = p_expediente_id and c.oferta_id = any(v_sel)
      order by c.generado_en, c.id;
    return;
  end if;

  insert into public.oferta_auditoria (oferta_id, expediente_id, accion, actor_id, snapshot)
  select o.id, p_expediente_id,
         case when o.id = any(v_sel) then 'aceptada' else 'rechazada' end,
         auth.uid(), to_jsonb(o)
  from public.oferta o
  where o.expediente_id = p_expediente_id
    and o.eliminada_en is null
    and o.estado is distinct from (
      case when o.id = any(v_sel) then 'aceptada' else 'rechazada' end
    )::estado_oferta;

  update public.oferta o
  set estado = case when o.id = any(v_sel) then 'aceptada' else 'rechazada' end::estado_oferta
  where o.expediente_id = p_expediente_id
    and o.eliminada_en is null
    and o.estado is distinct from (
      case when o.id = any(v_sel) then 'aceptada' else 'rechazada' end
    )::estado_oferta;

  -- Sobran los cancelados y los pendientes de firma de ofertas que salen de la
  -- selección. Los de ofertas que siguen elegidas se conservan: mismo id, mismo
  -- PDF, y los enlaces que ya se enviaron siguen valiendo.
  delete from public.contrato
  where expediente_id = p_expediente_id
    and (estado = 'cancelado'
         or (estado = 'generado' and not (oferta_id = any(v_sel))));

  insert into public.contrato (
    expediente_id, oferta_id, cliente_id, constructor_id,
    precio_final, garantia_anos, descripcion_trabajo, estado
  )
  select p_expediente_id, o.id, v_cliente_id, o.constructor_id,
         o.precio, o.garantia_anos, o.descripcion, 'generado'
  from public.oferta o
  where o.id = any(v_sel)
    and o.expediente_id = p_expediente_id
    and o.eliminada_en is null
  on conflict (oferta_id) do nothing;

  if v_estado <> 'adjudicado' then
    update public.expediente set estado = 'adjudicado' where id = p_expediente_id;
  end if;

  return query
    select c.id, c.oferta_id from public.contrato c
    where c.expediente_id = p_expediente_id and c.oferta_id = any(v_sel)
    order by c.generado_en, c.id;
end;
$$;

comment on function public.adjudicar_ofertas(uuid, uuid[]) is
  'Adjudica varias ofertas (un contrato por oferta), atómico e idempotente: la misma selección devuelve los contratos existentes; los de ofertas que siguen elegidas se conservan. Administrador, estimador o el cliente del expediente.';


-- ── 2. Fecha de inicio confirmada ──────────────────────────────────────────

alter table public.seguimiento_obra
  add column if not exists fecha_inicio_confirmada date,
  add column if not exists fecha_inicio_confirmada_por uuid references public.perfil(id),
  add column if not exists fecha_inicio_confirmada_en timestamptz;

comment on column public.seguimiento_obra.fecha_inicio_confirmada is
  'Inicio acordado tras la firma (constructor o administrador). Distinto de oferta.fecha_inicio (propuesto en la oferta) y de fecha_inicio_real (lo fija el primer reporte diario).';

create or replace function public.confirmar_fecha_inicio(p_contrato_id uuid, p_fecha date)
returns void
language plpgsql security definer
set search_path to 'public'
as $$
declare
  v_rol            text;
  v_constructor_id uuid;
  v_estado         text;
  v_seg_estado     text;
begin
  select rol into v_rol from public.perfil where id = auth.uid();

  select c.constructor_id, c.estado, s.estado
    into v_constructor_id, v_estado, v_seg_estado
  from public.contrato c
  join public.seguimiento_obra s on s.contrato_id = c.id
  where c.id = p_contrato_id
  for update of s;

  if not found then
    raise exception 'Contrato no encontrado o aún sin firmar.';
  end if;

  if not (v_rol = 'administrador' or v_constructor_id = auth.uid()) then
    raise exception 'No autorizado: solo el constructor del contrato o un administrador confirman la fecha de inicio.';
  end if;

  if v_estado <> 'firmado' or v_seg_estado <> 'no_iniciado' then
    raise exception 'La fecha de inicio solo se confirma con el contrato firmado y la obra sin iniciar (contrato: %, obra: %).', v_estado, v_seg_estado;
  end if;

  if p_fecha is null or p_fecha < current_date - 1 then
    raise exception 'La fecha de inicio confirmada no puede estar en el pasado.';
  end if;

  update public.seguimiento_obra
  set fecha_inicio_confirmada     = p_fecha,
      fecha_inicio_confirmada_por = auth.uid(),
      fecha_inicio_confirmada_en  = now(),
      actualizado_en              = now()
  where contrato_id = p_contrato_id;
end;
$$;


-- ── 3. Rol del usuario actual en un expediente ─────────────────────────────

create or replace function public.fn_rol_en_expediente(p_expediente_id uuid)
returns text
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $$
  select case
    when p.rol = 'administrador' then 'administrador'
    when p.rol = 'cliente' and e.cliente_id = auth.uid() then 'cliente'
    when p.rol = 'estimador' and public.fn_estimador_de_expediente(e.id) then 'estimador'
    when p.rol = 'constructor' and (
           exists (select 1 from public.oferta o
                   where o.expediente_id = e.id and o.constructor_id = auth.uid()
                     and o.eliminada_en is null)
        or (e.estado in ('estimado', 'en_oferta') and public.constructor_puede_ver_expediente(e.id))
      ) then 'constructor'
  end
  from public.expediente e
  join public.perfil p on p.id = auth.uid()
  where e.id = p_expediente_id;
$$;

comment on function public.fn_rol_en_expediente(uuid) is
  'Rol con el que el usuario actual ve el expediente (administrador, cliente dueño, estimador asignado o autor, constructor que ofertó o con el expediente disponible); NULL sin acceso.';


-- ── 4. Ficha común: resumen_expediente ─────────────────────────────────────

create or replace function public.fn_nombre_perfil(p_id uuid)
returns text
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $$
  select coalesce(nullif(trim(coalesce(p.nombre, '') || ' ' || coalesce(p.apellido, '')), ''), p.email)
  from public.perfil p where p.id = p_id;
$$;

create or replace function public.resumen_expediente(p_expediente_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path to 'public', 'pg_temp'
as $$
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
           c.url_pdf is not null as tiene_pdf, c.constructor_id,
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
$$;

comment on function public.resumen_expediente(uuid) is
  'Ficha común de un expediente adaptada al rol de quien consulta: estimación, ofertas, contratos con su oferta y su obra, próxima acción con responsable, faltantes, tareas, imprevistos y fichas normativas. Falla (42501) sin acceso.';


-- ── 5. Buscar expedientes visibles por número ──────────────────────────────

create or replace function public.buscar_expedientes(p_texto text)
returns table(id uuid, numero text, estado text)
language sql stable security definer
set search_path to 'public', 'pg_temp'
as $$
  select e.id, e.numero, e.estado::text
  from public.expediente e
  where length(trim(coalesce(p_texto, ''))) >= 3
    and e.numero ilike '%' || trim(p_texto) || '%'
    and public.fn_rol_en_expediente(e.id) is not null
  order by e.creado_en desc
  limit 10;
$$;


-- ── 6. Tareas por expediente ───────────────────────────────────────────────

create table if not exists public.tarea_expediente (
  id            uuid primary key default gen_random_uuid(),
  expediente_id uuid not null references public.expediente(id) on delete cascade,
  contrato_id   uuid references public.contrato(id) on delete cascade,
  tipo          text not null check (tipo in ('verificar_firma')),
  asignado_a    uuid not null references public.perfil(id),
  creado_por    uuid not null references public.perfil(id),
  origen        text not null default 'manual' check (origen in ('manual', 'asistente')),
  estado        text not null default 'abierta' check (estado in ('abierta', 'hecha', 'cancelada')),
  nota          text,
  creado_en     timestamptz not null default now(),
  cerrado_en    timestamptz
);

comment on table public.tarea_expediente is
  'Tareas asignadas a una persona sobre un expediente. Una abierta por contrato y tipo (idempotencia). Se crean por RPC.';

create unique index if not exists tarea_expediente_abierta_uk
  on public.tarea_expediente (contrato_id, tipo) where estado = 'abierta';
create index if not exists tarea_expediente_asignado_idx
  on public.tarea_expediente (asignado_a) where estado = 'abierta';

alter table public.tarea_expediente enable row level security;

drop policy if exists tarea_select on public.tarea_expediente;
create policy tarea_select on public.tarea_expediente for select to authenticated
  using (asignado_a = auth.uid() or creado_por = auth.uid()
         or public.fn_rol_actual() = 'administrador'
         or (public.fn_rol_actual() = 'estimador' and public.fn_estimador_de_expediente(expediente_id)));

create or replace function public.asignar_verificacion_firma(p_contrato_id uuid, p_origen text default 'manual')
returns jsonb
language plpgsql security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_rol      text;
  c          record;
  v_asignado uuid;
  v_tarea    public.tarea_expediente;
  v_nueva    boolean := false;
begin
  select x.id, x.estado::text as estado, x.expediente_id, e.estimador_id, e.numero
    into c
  from public.contrato x join public.expediente e on e.id = x.expediente_id
  where x.id = p_contrato_id;
  if not found then
    raise exception 'Contrato no encontrado.' using errcode = '42501';
  end if;

  v_rol := public.fn_rol_en_expediente(c.expediente_id);
  if v_rol is null or v_rol not in ('administrador', 'estimador') then
    raise exception 'No autorizado: solo administración o el estimador del expediente asignan la verificación de la firma.' using errcode = '42501';
  end if;

  if c.estado <> 'generado' then
    raise exception 'El contrato no está pendiente de firma (estado actual: %).', c.estado;
  end if;

  -- Responsable: el estimador del expediente (lleva la relación con el
  -- cliente); sin estimador, quien asigna si es administrador.
  v_asignado := coalesce(c.estimador_id, case when v_rol = 'administrador' then auth.uid() end);
  if v_asignado is null then
    raise exception 'El expediente no tiene estimador asignado: asígnalo antes de crear la tarea.';
  end if;

  insert into public.tarea_expediente (expediente_id, contrato_id, tipo, asignado_a, creado_por, origen)
  values (c.expediente_id, p_contrato_id, 'verificar_firma', v_asignado, auth.uid(),
          case when p_origen = 'asistente' then 'asistente' else 'manual' end)
  on conflict (contrato_id, tipo) where estado = 'abierta' do nothing
  returning * into v_tarea;

  if v_tarea.id is not null then
    v_nueva := true;
  else
    select * into v_tarea from public.tarea_expediente
    where contrato_id = p_contrato_id and tipo = 'verificar_firma' and estado = 'abierta';
  end if;

  return jsonb_build_object(
    'id', v_tarea.id, 'nueva', v_nueva, 'expediente_id', c.expediente_id, 'numero', c.numero,
    'contrato_id', p_contrato_id, 'asignado_id', v_tarea.asignado_a,
    'asignado_nombre', public.fn_nombre_perfil(v_tarea.asignado_a), 'creado_en', v_tarea.creado_en);
end;
$$;

-- Al firmarse o cancelarse el contrato, la verificación de firma se cierra sola.
create or replace function public.fn_contrato_cierra_tareas()
returns trigger
language plpgsql security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if old.estado = 'generado' and new.estado is distinct from old.estado then
    update public.tarea_expediente
    set estado = case when new.estado in ('firmado', 'en_ejecucion', 'completado') then 'hecha' else 'cancelada' end,
        cerrado_en = now()
    where contrato_id = new.id and tipo = 'verificar_firma' and estado = 'abierta';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_contrato_cierra_tareas on public.contrato;
create trigger trg_contrato_cierra_tareas
  after update of estado on public.contrato
  for each row execute function public.fn_contrato_cierra_tareas();


-- ── 7. Registro de acciones del asistente ──────────────────────────────────

create table if not exists public.asistente_accion (
  id                    uuid primary key default gen_random_uuid(),
  usuario_id            uuid not null references public.perfil(id),
  rol                   public.rol_usuario not null,
  expediente_id         uuid references public.expediente(id) on delete set null,
  herramienta           text not null,
  parametros            jsonb not null default '{}'::jsonb,
  estado                text not null check (estado in ('consulta', 'propuesta', 'ejecutada', 'rechazada', 'descartada', 'error')),
  requiere_confirmacion boolean not null default false,
  resultado             jsonb,
  clave_idempotencia    text,
  creado_en             timestamptz not null default now(),
  actualizado_en        timestamptz not null default now()
);

comment on table public.asistente_accion is
  'Lo que el asistente consulta, propone y ejecuta en nombre de un usuario: quién, con qué rol, sobre qué expediente, con qué parámetros y con qué resultado. Lo escribe solo la función asistente-ia (service role).';

create unique index if not exists asistente_accion_propuesta_uk
  on public.asistente_accion (usuario_id, clave_idempotencia)
  where estado = 'propuesta' and clave_idempotencia is not null;
create index if not exists asistente_accion_exp_idx on public.asistente_accion (expediente_id, creado_en desc);

alter table public.asistente_accion enable row level security;

drop policy if exists asistente_accion_select on public.asistente_accion;
create policy asistente_accion_select on public.asistente_accion for select to authenticated
  using (usuario_id = auth.uid() or public.fn_rol_actual() = 'administrador');


-- ── Permisos ───────────────────────────────────────────────────────────────

revoke all on function public.confirmar_fecha_inicio(uuid, date)            from public, anon;
revoke all on function public.fn_rol_en_expediente(uuid)                   from public, anon;
revoke all on function public.fn_nombre_perfil(uuid)                       from public, anon;
revoke all on function public.resumen_expediente(uuid)                     from public, anon;
revoke all on function public.buscar_expedientes(text)                     from public, anon;
revoke all on function public.asignar_verificacion_firma(uuid, text)       from public, anon;
revoke all on function public.fn_contrato_cierra_tareas()                  from public, anon, authenticated;

grant execute on function public.confirmar_fecha_inicio(uuid, date)        to authenticated;
grant execute on function public.fn_rol_en_expediente(uuid)                to authenticated;
grant execute on function public.fn_nombre_perfil(uuid)                    to authenticated;
grant execute on function public.resumen_expediente(uuid)                  to authenticated;
grant execute on function public.buscar_expedientes(text)                  to authenticated;
grant execute on function public.asignar_verificacion_firma(uuid, text)    to authenticated;

grant select on public.tarea_expediente to authenticated;
grant select on public.asistente_accion to authenticated;
grant all on public.tarea_expediente to service_role;
grant all on public.asistente_accion to service_role;

commit;
