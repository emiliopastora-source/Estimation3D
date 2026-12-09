// ── Herramientas del agente Estimation3D ─────────────────────────────────────
//
// Lo que el asistente puede consultar y hacer en nombre de la persona que le
// habla. Tres reglas para todas:
//
//  · El permiso lo decide la base, no el modelo: las lecturas y escrituras van
//    con el JWT del usuario (cliente `dbUsuario`), así que rigen las mismas
//    funciones SQL y políticas RLS que en la pantalla. `resumen_expediente`
//    valida rol y acceso; los RPC de escritura, rol, permiso y estado.
//  · Todo queda en `asistente_accion`: quién lo pidió, con qué rol, sobre qué
//    expediente, con qué parámetros y con qué resultado.
//  · Nada que fije datos se guarda sin confirmación: el reporte diario se
//    PROPONE (estado 'propuesta') y se ejecuta solo cuando la persona pulsa
//    «Confirmar» (ver `ejecutarAccionConfirmada`), sin pasar por el modelo.
//    Aceptar ofertas, firmar y cancelar no son herramientas: el asistente
//    abre la pantalla donde la persona lo hace, con su propia confirmación.
//
// Idempotencia: la tarea de verificación es única por contrato (índice en la
// base); el reporte es único por obra, fecha y servicio (se actualiza, nunca
// se duplica); una propuesta nueva con la misma clave sustituye a la anterior.
// ─────────────────────────────────────────────────────────────────────────────

import { fechaLegible, fechasLegibles } from './fechas.ts';

export type Rol = 'cliente' | 'estimador' | 'constructor' | 'administrador';

/** Enlace que la interfaz pinta como botón; `ruta` es una ruta interna de la app. */
export interface Enlace {
  tipo: 'expediente' | 'contrato' | 'contrato_pdf' | 'obra' | 'oferta';
  numero?: string;
  ruta?: string;
  query?: Record<string, string>;
  url?: string;
}

/** Acción que la interfaz pinta como tarjeta (con Confirmar/Descartar si está propuesta). */
export interface AccionVM {
  id: string;
  herramienta: string;
  estado: 'propuesta' | 'ejecutada' | 'rechazada' | 'descartada' | 'error';
  requiere_confirmacion: boolean;
  datos: Record<string, unknown>;
}

export interface Ctx {
  db: any;           // service role: solo para el registro y lo que la base no expone por RPC
  dbUsuario: any;    // con el JWT del usuario: permisos reales
  userId: string;
  rol: Rol;
  expedienteActivo: string;
  lang: string;
  enlaces: Enlace[];
  acciones: AccionVM[];
}

const VIGENCIA_PROPUESTA_MIN = 30;
const ZONA_HORARIA = 'America/Toronto';

// ── Definición de herramientas (lo que ve el modelo) ─────────────────────────

export const HERRAMIENTAS = [
  {
    name: 'buscar_expediente',
    description:
      'Busca expedientes por número o parte del número (p. ej. "4346" o "EXP-20261126-4346") entre los que ' +
      'el usuario actual puede ver. Úsala cuando el usuario nombre un expediente distinto del activo. ' +
      'Devuelve id, número y estado de cada coincidencia (máximo 10).',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { texto: { type: 'string', description: 'Número o parte del número, mínimo 3 caracteres.' } },
      required: ['texto'],
      additionalProperties: false,
    },
  },
  {
    name: 'resumen_expediente',
    description:
      'Ficha del expediente tal como la ve el usuario actual: estado, estimación, ofertas, contratos con su ' +
      'oferta y su obra (avance, fechas de inicio propuesta / confirmada / real), la próxima acción con su ' +
      'responsable, lo que falta (faltantes) con quién lo completa, tareas abiertas, imprevistos del catálogo ' +
      'y fichas normativas. Úsala para «qué falta», «en qué estado está», «quién tiene el turno». ' +
      'Sin expediente_id usa el expediente activo.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { expediente_id: { type: 'string', description: 'UUID del expediente (de buscar_expediente).' } },
      additionalProperties: false,
    },
  },
  {
    name: 'ver_oferta_y_contrato',
    description:
      'Devuelve la oferta aceptada y el contrato del expediente (estado, precio, fechas, si falta la firma) ' +
      'con un enlace a la pantalla del contrato y otro al PDF. Úsala para «muéstrame la oferta aceptada», ' +
      '«abre el contrato». No firma ni acepta nada. Sin expediente_id usa el expediente activo.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: { expediente_id: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'asignar_verificacion_firma',
    description:
      'Crea (o devuelve si ya existe) la tarea de verificar la firma de un contrato pendiente de firma y la ' +
      'asigna al responsable: el estimador del expediente o, sin estimador, al administrador que la pide. ' +
      'Solo administración o el estimador del expediente. Se cierra sola cuando el contrato se firma. ' +
      'Sin contrato_id usa el único contrato pendiente de firma del expediente.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        expediente_id: { type: 'string' },
        contrato_id:   { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'preparar_reporte_diario',
    description:
      'Prepara (NO guarda) el reporte diario de obra de un contrato firmado o en ejecución: reconoce las ' +
      'actividades en el catálogo del servicio, calcula el avance y devuelve una PROPUESTA que el usuario ' +
      'confirma con un botón. Si ya hay reporte de ese día, la propuesta lo actualiza (nunca duplica). Si es ' +
      'el primer reporte, avisa de que fija la fecha de inicio real y pasa el contrato a «en ejecución». ' +
      'Solo el constructor del contrato o administración. Si falta un dato obligatorio, lo dice.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        expediente_id:         { type: 'string' },
        contrato_id:           { type: 'string' },
        fecha:                 { type: 'string', description: 'AAAA-MM-DD. Por defecto, hoy (hora de Montréal).' },
        actividades:           { type: 'array', items: { type: 'string' }, description: 'Actividades realizadas, tal como las dijo el usuario.' },
        porcentaje_avance_dia: { type: 'number', description: 'Avance del día en %, 0–100. Obligatorio: si el usuario no lo dio, no lo inventes.' },
        horas_trabajadas:      { type: 'number', description: 'Por defecto 8.' },
        hora_inicio:           { type: 'string', description: 'HH:MM. Por defecto 07:00.' },
        descripcion:           { type: 'string' },
        servicio_id:           { type: 'integer', description: 'Solo si el contrato tiene varios servicios y no se deduce de las actividades.' },
      },
      required: ['actividades'],
      additionalProperties: false,
    },
  },
] as const;

// ── Utilidades ───────────────────────────────────────────────────────────────

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function hoyMontreal(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA_HORARIA, year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date());
}

const normaliza = (s: string) =>
  s.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

/** Error de herramienta con código estable: se devuelve al modelo, no al usuario directamente. */
class ErrorHerramienta extends Error {
  constructor(public codigo: string, mensaje: string, public extra: Record<string, unknown> = {}) {
    super(mensaje);
  }
}

/** Mensaje de un error de PostgREST/RPC, sin detalles internos. */
function mensajeRpc(error: any): string {
  return String(error?.message ?? 'Error').slice(0, 300);
}

// ── Rutas de la app por rol (las mismas que usa la ficha en el frontend) ────

export function rutaExpediente(rol: Rol, r: any): Enlace {
  const e = r.expediente;
  let ruta: string;
  if (rol === 'cliente') ruta = `/client/file/my-file/${e.id}`;
  else if (rol === 'administrador') ruta = `/admin/file/edit/${e.id}`;
  else if (rol === 'estimador') {
    ruta = e.estado === 'nuevo' ? `/estimator/file-to-be-estimated/${e.id}`
         : e.estado === 'en_estimacion' ? `/estimator/file-under-estimation/${e.id}`
         : `/estimator/estimated-file/${e.id}`;
  } else {
    const mia = r.ofertas?.mia;
    ruta = mia?.id ? `/builder/my-offer/${mia.id}` : `/builder/make-offer/${e.id}`;
  }
  return { tipo: 'expediente', numero: e.numero, ruta };
}

export function rutaContrato(rol: Rol, r: any, c: any): Enlace {
  const numero = r.expediente.numero;
  if (rol === 'cliente') return { tipo: 'contrato', numero, ruta: '/client/contracts', query: { contrato: c.id } };
  if (rol === 'administrador') return { tipo: 'contrato', numero, ruta: `/admin/contract/edit/${c.id}` };
  if (rol === 'estimador') return { tipo: 'contrato', numero, ruta: `/estimator/estimated-file/${r.expediente.id}` };
  return c.estado === 'generado'
    ? { tipo: 'contrato', numero, ruta: `/builder/my-offer/${c.oferta.id}` }
    : { tipo: 'contrato', numero, ruta: `/builder/construction-monitoring/monitoring/${c.id}` };
}

export function rutaObra(rol: Rol, r: any, c: any): Enlace {
  const numero = r.expediente.numero;
  if (rol === 'constructor') return { tipo: 'obra', numero, ruta: `/builder/construction-monitoring/monitoring/${c.id}` };
  if (rol === 'administrador') return { tipo: 'obra', numero, ruta: `/admin/construction-monitoring/monitoring/${c.id}` };
  if (rol === 'estimador') return { tipo: 'obra', numero, ruta: `/estimator/construction-monitoring/monitoring/${c.id}` };
  return { tipo: 'obra', numero, ruta: '/client/construction-monitoring/list', query: { contrato: c.id } };
}

function agregarEnlace(ctx: Ctx, e: Enlace) {
  const clave = JSON.stringify(e);
  if (!ctx.enlaces.some((x) => JSON.stringify(x) === clave)) ctx.enlaces.push(e);
}

// ── Registro (asistente_accion) ──────────────────────────────────────────────

async function registrar(
  ctx: Ctx, herramienta: string, expedienteId: string | null, parametros: unknown,
  estado: string, resultado: unknown, extra: { requiere_confirmacion?: boolean; clave?: string } = {},
): Promise<string | null> {
  try {
    const { data, error } = await ctx.db.from('asistente_accion').insert({
      usuario_id:            ctx.userId,
      rol:                   ctx.rol,
      expediente_id:         expedienteId,
      herramienta,
      parametros:            parametros ?? {},
      estado,
      requiere_confirmacion: !!extra.requiere_confirmacion,
      resultado:             resultado ?? null,
      clave_idempotencia:    extra.clave ?? null,
    }).select('id').single();
    if (error) throw error;
    return data.id as string;
  } catch (e) {
    console.error('asistente_accion', e);
    return null;
  }
}

// ── Lecturas con los permisos del usuario ────────────────────────────────────

async function resumen(ctx: Ctx, expedienteId?: string): Promise<any> {
  const id = expedienteId && UUID.test(expedienteId) ? expedienteId : ctx.expedienteActivo;
  const { data, error } = await ctx.dbUsuario.rpc('resumen_expediente', { p_expediente_id: id });
  if (error) {
    throw new ErrorHerramienta('sin_acceso',
      'Expediente no encontrado o sin acceso para este usuario. Pide el número exacto o usa buscar_expediente.');
  }
  return data;
}

/** Resumen compacto para el modelo: lo necesario para responder, sin ruido. */
function resumenParaModelo(ctx: Ctx, r: any) {
  const contratos = (r.contratos ?? []).map((c: any) => ({
    contrato_id:      c.id,
    estado:           c.estado,
    constructor:      c.constructor_nombre,
    precio_final:     c.precio_final,
    firmado_en:       c.firmado_en,
    tiene_pdf:        c.tiene_pdf,
    fecha_inicio: {
      propuesta_en_oferta: c.oferta?.fecha_inicio_propuesta ?? null,
      confirmada:          c.obra?.fecha_inicio_confirmada ?? null,
      real:                c.obra?.fecha_inicio_real ?? null,
    },
    obra: c.obra ? {
      estado:            c.obra.estado,
      avance_pct:        Number(c.obra.porcentaje),
      reportes:          c.obra.reportes,
      ultimo_reporte:    c.obra.ultimo_reporte,
      fecha_fin_real:    c.obra.fecha_fin_real,
    } : 'sin obra: se crea al firmar el contrato',
    proxima_accion:   c.proxima_accion,
    enlace_contrato:  rutaContrato(ctx.rol, r, c),
    enlace_obra:      c.obra ? rutaObra(ctx.rol, r, c) : null,
  }));
  return {
    tu_rol_en_el_expediente: r.rol,
    expediente: { id: r.expediente.id, numero: r.expediente.numero, estado: r.expediente.estado,
                  servicio: r.expediente.servicio?.[ctx.lang] ?? r.expediente.servicio?.fr },
    enlace_expediente: rutaExpediente(ctx.rol, r),
    cliente:   r.cliente?.nombre ?? null,
    estimador: r.estimador?.nombre ?? null,
    estimacion: r.estimacion ? { min: r.estimacion.costo_min, max: r.estimacion.costo_max } : null,
    ofertas: r.ofertas,
    contratos,
    proxima_accion: r.proxima_accion,
    faltantes: (r.faltantes ?? []).map((f: any) => {
      const c = (r.contratos ?? []).find((x: any) => x.id === f.contrato_id);
      const donde = !c ? null
        : f.codigo === 'firma_cliente' ? rutaContrato(f.responsable_rol as Rol, r, c)
        : (f.codigo === 'primer_reporte' || f.codigo === 'fecha_inicio_confirmada') ? rutaObra(f.responsable_rol as Rol, r, c)
        : f.codigo === 'cierre_contrato' || f.codigo === 'pdf_contrato' ? rutaContrato('administrador', r, c)
        : null;
      return { ...f, donde_lo_completa: donde?.ruta ?? null };
    }),
    tareas_abiertas: r.tareas,
    imprevistos_catalogo: (r.imprevistos ?? []).map((i: any) => ({
      codigo: i.codigo, titulo: i[`titulo_${ctx.lang}`] ?? i.titulo_fr,
      requiere_aprobacion: i.requiere_aprobacion, ficha: i.ficha_codigo })),
    fichas_normativas: (r.fichas ?? []).map((f: any) => ({ codigo: f.codigo, titulo: f[`titulo_${ctx.lang}`] ?? f.titulo_fr })),
    senales_imprevisto_abiertas: r.senales_imprevisto ?? undefined,
  };
}

// ── Ejecutores ───────────────────────────────────────────────────────────────

async function buscarExpediente(ctx: Ctx, input: any) {
  const texto = String(input?.texto ?? '').trim();
  const { data, error } = await ctx.dbUsuario.rpc('buscar_expedientes', { p_texto: texto });
  if (error) throw new ErrorHerramienta('error_busqueda', mensajeRpc(error));
  await registrar(ctx, 'buscar_expediente', null, { texto }, 'consulta', { n: data?.length ?? 0 });
  if (!data?.length) {
    return { coincidencias: [], nota: `Ningún expediente visible para este usuario contiene «${texto}».` };
  }
  return { coincidencias: data };
}

async function resumenExpediente(ctx: Ctx, input: any) {
  const r = await resumen(ctx, input?.expediente_id);
  agregarEnlace(ctx, rutaExpediente(ctx.rol, r));
  await registrar(ctx, 'resumen_expediente', r.expediente.id, input ?? {}, 'consulta',
    { proxima_accion: r.proxima_accion?.codigo, faltantes: (r.faltantes ?? []).map((f: any) => f.codigo) });
  return resumenParaModelo(ctx, r);
}

async function verOfertaYContrato(ctx: Ctx, input: any) {
  const r = await resumen(ctx, input?.expediente_id);
  const contratos = r.contratos ?? [];
  if (!contratos.length) {
    await registrar(ctx, 'ver_oferta_y_contrato', r.expediente.id, input ?? {}, 'consulta', { contratos: 0 });
    return {
      expediente: r.expediente.numero, estado: r.expediente.estado,
      nota: r.rol === 'constructor' && ['adjudicado', 'contratado'].includes(r.expediente.estado)
        ? 'Tu oferta no fue la elegida en este expediente.'
        : 'Aún no hay oferta aceptada ni contrato en este expediente.',
      proxima_accion: r.proxima_accion,
    };
  }

  // PDF, solo para contratos que el usuario ve (resumen_expediente ya filtró
  // por rol) y que tienen PDF. Si la oferta trae el contrato del constructor
  // (archivo.es_contrato), ESE es el contrato: su URL pública (bucket
  // 'archivos'). Si no, el PDF que genera la plataforma: URL firmada de 10 min.
  const salida = [];
  for (const c of contratos) {
    let pdf: string | null = null;
    if (c.tiene_pdf) {
      const { data: fila } = await ctx.db.from('contrato').select('url_pdf, oferta_id').eq('id', c.id).single();
      const { data: propio } = fila?.oferta_id
        ? await ctx.db.from('archivo').select('url_storage')
            .eq('oferta_id', fila.oferta_id).eq('es_contrato', true).maybeSingle()
        : { data: null };
      if (propio?.url_storage) {
        pdf = ctx.db.storage.from('archivos').getPublicUrl(propio.url_storage).data?.publicUrl ?? null;
      } else if (fila?.url_pdf) {
        const { data: firmado } = await ctx.db.storage.from('contratos').createSignedUrl(fila.url_pdf, 600);
        pdf = firmado?.signedUrl ?? null;
      }
    }
    const enlace = rutaContrato(ctx.rol, r, c);
    agregarEnlace(ctx, enlace);
    if (pdf) agregarEnlace(ctx, { tipo: 'contrato_pdf', numero: r.expediente.numero, url: pdf });
    salida.push({
      contrato_id: c.id,
      estado_contrato: c.estado,
      falta_firma: c.estado === 'generado',
      quien_firma: c.estado === 'generado' ? (r.cliente?.nombre ?? 'el cliente') : null,
      firmado_en: c.firmado_en,
      oferta_aceptada: {
        constructor: c.constructor_nombre, precio: c.precio_final,
        plazo_semanas: [c.oferta?.plazo_min, c.oferta?.plazo_max], garantia_anos: c.oferta?.garantia_anos,
        fecha_inicio_propuesta: c.oferta?.fecha_inicio_propuesta,
      },
      pdf_disponible: !!pdf,
      enlace_contrato: enlace,
    });
  }
  await registrar(ctx, 'ver_oferta_y_contrato', r.expediente.id, input ?? {}, 'consulta',
    { contratos: salida.map((s) => ({ id: s.contrato_id, estado: s.estado_contrato })) });
  return { expediente: r.expediente.numero, contratos: salida,
           nota: 'Los enlaces se muestran al usuario como botones debajo de tu respuesta.' };
}

async function asignarVerificacionFirma(ctx: Ctx, input: any) {
  const r = await resumen(ctx, input?.expediente_id);
  const pendientes = (r.contratos ?? []).filter((c: any) => c.estado === 'generado');
  let contratoId: string | undefined = input?.contrato_id;
  if (!contratoId) {
    if (pendientes.length === 0) {
      await registrar(ctx, 'asignar_verificacion_firma', r.expediente.id, input ?? {}, 'rechazada', { motivo: 'sin_contrato_pendiente' });
      return { hecho: false, motivo: 'No hay ningún contrato pendiente de firma en este expediente.', proxima_accion: r.proxima_accion };
    }
    if (pendientes.length > 1) {
      return { hecho: false, motivo: 'Hay varios contratos pendientes de firma: pregunta cuál.',
               contratos: pendientes.map((c: any) => ({ contrato_id: c.id, constructor: c.constructor_nombre })) };
    }
    contratoId = pendientes[0].id;
  }

  const { data, error } = await ctx.dbUsuario.rpc('asignar_verificacion_firma', { p_contrato_id: contratoId, p_origen: 'asistente' });
  if (error) {
    const motivo = mensajeRpc(error);
    await registrar(ctx, 'asignar_verificacion_firma', r.expediente.id, { contrato_id: contratoId }, 'rechazada', { motivo });
    return { hecho: false, motivo };
  }
  const id = await registrar(ctx, 'asignar_verificacion_firma', r.expediente.id, { contrato_id: contratoId }, 'ejecutada', data);
  agregarEnlace(ctx, rutaExpediente(ctx.rol, r));
  if (id) {
    ctx.acciones.push({ id, herramienta: 'asignar_verificacion_firma', estado: 'ejecutada', requiere_confirmacion: false,
      datos: { numero: r.expediente.numero, asignado: data.asignado_nombre, nueva: data.nueva, creado_en: data.creado_en } });
  }
  return {
    hecho: true,
    ya_existia: !data.nueva,
    tarea: { id: data.id, asignada_a: data.asignado_nombre, desde: data.creado_en },
    nota: 'La tarea se cierra sola cuando el contrato quede firmado. Se ve en la ficha del expediente.',
  };
}

interface PropuestaReporte {
  expediente_id: string;
  numero: string;
  contrato_id: string;
  seguimiento_id: string;
  constructor_id: string;
  servicio_id: number;
  fecha: string;
  hora_inicio: string;
  horas_trabajadas: number;
  porcentaje_avance_dia: number;
  descripcion: string | null;
  actividad_ids: string[];
  actividades: string[];
  no_reconocidas: string[];
  primer_reporte: boolean;
  /** Inicio confirmado tras la firma; la tarjeta avisa si el primer reporte lleva otra fecha. */
  inicio_confirmado: string | null;
  actualiza_reporte_id: string | null;
  avance_actual: number;
}

async function prepararReporteDiario(ctx: Ctx, input: any) {
  if (!['constructor', 'administrador'].includes(ctx.rol)) {
    await registrar(ctx, 'preparar_reporte_diario', null, input ?? {}, 'rechazada', { motivo: 'rol' });
    return { hecho: false, motivo: 'Solo el constructor del contrato o administración registran reportes de obra.' };
  }
  const r = await resumen(ctx, input?.expediente_id);
  if (r.expediente.estado === 'archivado') {
    return { hecho: false, motivo: 'El expediente está archivado: no admite reportes.' };
  }

  // Contrato: el indicado o el único con obra abierta.
  const abiertos = (r.contratos ?? []).filter((c: any) =>
    ['firmado', 'en_ejecucion'].includes(c.estado) && c.obra && !['completado', 'pausado'].includes(c.obra.estado));
  const c = input?.contrato_id ? abiertos.find((x: any) => x.id === input.contrato_id) : abiertos.length === 1 ? abiertos[0] : null;
  if (!c) {
    const generados = (r.contratos ?? []).filter((x: any) => x.estado === 'generado');
    await registrar(ctx, 'preparar_reporte_diario', r.expediente.id, input ?? {}, 'rechazada', { motivo: 'sin_obra_abierta' });
    return {
      hecho: false,
      motivo: abiertos.length > 1 ? 'Hay varias obras abiertas: pregunta de qué contrato es el reporte.'
            : generados.length ? 'El contrato aún no está firmado: la obra no existe hasta la firma del cliente.'
            : 'No hay una obra abierta (firmada o en ejecución, sin completar ni pausar) en este expediente.',
      contratos: abiertos.map((x: any) => ({ contrato_id: x.id, constructor: x.constructor_nombre })),
      proxima_accion: r.proxima_accion,
    };
  }

  // Datos del contrato que la ficha no trae: servicios y constructor.
  const { data: k } = await ctx.db.from('contrato')
    .select('servicio_ids, constructor_id, expediente:expediente_id ( servicio_id )')
    .eq('id', c.id).single();
  const servicios: number[] = (k?.servicio_ids?.length ? k.servicio_ids : [k?.expediente?.servicio_id]).filter(Boolean);

  // Actividades del catálogo de esos servicios.
  const { data: catalogo } = await ctx.db.from('actividad_servicio')
    .select('id, servicio_id, nombre_es, nombre_fr, nombre_en').in('servicio_id', servicios).eq('activo', true);
  const cat = (catalogo ?? []) as any[];

  const pedidas: string[] = (Array.isArray(input?.actividades) ? input.actividades : [])
    .map((s: unknown) => String(s ?? '').trim()).filter(Boolean).slice(0, 30);
  const reconocidas: any[] = [];
  const noReconocidas: string[] = [];
  for (const texto of pedidas) {
    const t = normaliza(texto);
    let mejor: any = null, mejorPuntos = 0;
    for (const a of cat) {
      for (const nombre of [a.nombre_es, a.nombre_fr, a.nombre_en]) {
        const n = normaliza(nombre ?? '');
        if (!n) continue;
        let p = 0;
        if (n === t) p = 1;
        else if (n.includes(t) || t.includes(n)) p = 0.85;
        else {
          const tn = n.split(' ').filter((w) => w.length > 2);
          const tt = new Set(t.split(' ').filter((w) => w.length > 2));
          const comunes = tn.filter((w) => tt.has(w)).length;
          p = tn.length ? comunes / tn.length : 0;
        }
        if (p > mejorPuntos) { mejor = a; mejorPuntos = p; }
      }
    }
    if (mejor && mejorPuntos >= 0.6) {
      if (!reconocidas.some((x) => x.id === mejor.id)) reconocidas.push(mejor);
    } else {
      noReconocidas.push(texto);
    }
  }

  // Servicio del parte.
  let servicioId: number | null = null;
  if (servicios.length === 1) servicioId = servicios[0];
  else if (input?.servicio_id && servicios.includes(Number(input.servicio_id))) servicioId = Number(input.servicio_id);
  else {
    const deActividades = [...new Set(reconocidas.map((a) => a.servicio_id))];
    if (deActividades.length === 1) servicioId = deActividades[0];
  }

  // Datos obligatorios que faltan: cuál, quién lo completa y dónde.
  const donde = rutaObra(ctx.rol, r, c);
  const faltan: { dato: string; quien: string; donde: string }[] = [];
  const pct = input?.porcentaje_avance_dia;
  if (pct === undefined || pct === null || !Number.isFinite(Number(pct))) {
    faltan.push({ dato: 'porcentaje_avance_dia (avance del día, 0–100 %)', quien: 'el constructor del contrato', donde: donde.ruta! });
  }
  if (servicioId == null) {
    faltan.push({ dato: `servicio del parte (contrato con varios servicios: ${servicios.join(', ')})`, quien: 'el constructor del contrato', donde: donde.ruta! });
  }
  if (!pedidas.length) {
    faltan.push({ dato: 'actividades realizadas', quien: 'el constructor del contrato', donde: donde.ruta! });
  }
  if (faltan.length) {
    agregarEnlace(ctx, donde);
    await registrar(ctx, 'preparar_reporte_diario', r.expediente.id, input ?? {}, 'rechazada', { faltan });
    return {
      hecho: false, faltan,
      actividades_reconocidas: reconocidas.map((a) => a[`nombre_${ctx.lang}`] ?? a.nombre_fr),
      no_reconocidas: noReconocidas,
      catalogo_actividades: cat.filter((a) => servicioId == null || a.servicio_id === servicioId)
        .map((a) => a[`nombre_${ctx.lang}`] ?? a.nombre_fr),
      nota: 'Pide al usuario solo lo que falta. No inventes el porcentaje.',
    };
  }

  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(String(input?.fecha ?? '')) ? String(input.fecha) : hoyMontreal();
  if (fecha > hoyMontreal()) {
    return { hecho: false, motivo: 'No se registran reportes de fechas futuras.' };
  }
  const horaInicio = /^\d{2}:\d{2}$/.test(String(input?.hora_inicio ?? '')) ? String(input.hora_inicio) : '07:00';
  const horas = Math.min(24, Math.max(0, Number(input?.horas_trabajadas ?? 8)));
  const avance = Math.min(100, Math.max(0, Number(pct)));

  // ¿Ya hay reporte ese día para ese servicio? Entonces se actualiza.
  const { data: previo } = await ctx.db.from('reporte_diario')
    .select('id, porcentaje_avance_dia, horas_trabajadas')
    .eq('seguimiento_id', c.obra.id).eq('fecha', fecha).eq('servicio_id', servicioId).maybeSingle();

  const descripcionLibre = String(input?.descripcion ?? '').trim();
  const otras = noReconocidas.length ? `Otras actividades: ${noReconocidas.join('; ')}` : '';
  const propuesta: PropuestaReporte = {
    expediente_id: r.expediente.id,
    numero: r.expediente.numero,
    contrato_id: c.id,
    seguimiento_id: c.obra.id,
    constructor_id: k?.constructor_id ?? c.constructor_id,
    servicio_id: servicioId!,
    fecha,
    hora_inicio: horaInicio,
    horas_trabajadas: horas,
    porcentaje_avance_dia: avance,
    descripcion: [descripcionLibre, otras].filter(Boolean).join('\n') || null,
    actividad_ids: reconocidas.map((a) => a.id),
    actividades: reconocidas.map((a) => a[`nombre_${ctx.lang}`] ?? a.nombre_fr),
    no_reconocidas: noReconocidas,
    primer_reporte: Number(c.obra.reportes ?? 0) === 0 && !c.obra.fecha_inicio_real,
    inicio_confirmado: c.obra.fecha_inicio_confirmada ?? null,
    actualiza_reporte_id: previo?.id ?? null,
    avance_actual: Number(c.obra.porcentaje ?? 0),
  };

  // Una sola propuesta abierta por obra, fecha y servicio: la nueva sustituye a la anterior.
  const clave = `reporte:${propuesta.seguimiento_id}:${fecha}:${servicioId}`;
  await ctx.db.from('asistente_accion').update({ estado: 'descartada', actualizado_en: new Date().toISOString() })
    .eq('usuario_id', ctx.userId).eq('clave_idempotencia', clave).eq('estado', 'propuesta');
  const id = await registrar(ctx, 'preparar_reporte_diario', r.expediente.id, propuesta, 'propuesta', null,
    { requiere_confirmacion: true, clave });
  if (!id) throw new ErrorHerramienta('registro', 'No se pudo registrar la propuesta.');

  ctx.acciones.push({ id, herramienta: 'preparar_reporte_diario', estado: 'propuesta', requiere_confirmacion: true,
    datos: propuesta as unknown as Record<string, unknown> });
  agregarEnlace(ctx, donde);

  return {
    hecho: false,
    propuesta_creada: true,
    requiere_confirmacion_del_usuario: true,
    resumen: {
      expediente: propuesta.numero, fecha, horas, avance_dia_pct: avance,
      actividades: propuesta.actividades, no_reconocidas: noReconocidas,
      actualiza_reporte_existente: !!propuesta.actualiza_reporte_id,
      primer_reporte: propuesta.primer_reporte,
    },
    aviso_primer_reporte: propuesta.primer_reporte
      ? `Es el PRIMER reporte: al confirmarlo, la fecha de inicio real quedará fijada en ${fechaLegible(fecha, ctx.lang)} a las ${horaInicio} y el contrato pasará a «en ejecución».`
        + (propuesta.inicio_confirmado && propuesta.inicio_confirmado !== fecha
          ? ` Ojo: la fecha de inicio confirmada era ${fechaLegible(propuesta.inicio_confirmado, ctx.lang)}; díselo al usuario.`
          : '')
      : null,
    nota: 'NO está guardado. El usuario lo revisa y pulsa «Confirmar» en la tarjeta que aparece bajo tu respuesta. No digas que está registrado.',
  };
}

// ── Despacho ─────────────────────────────────────────────────────────────────

export async function ejecutarHerramienta(ctx: Ctx, nombre: string, input: any): Promise<{ contenido: string; error: boolean }> {
  try {
    let res: unknown;
    switch (nombre) {
      case 'buscar_expediente':          res = await buscarExpediente(ctx, input); break;
      case 'resumen_expediente':         res = await resumenExpediente(ctx, input); break;
      case 'ver_oferta_y_contrato':      res = await verOfertaYContrato(ctx, input); break;
      case 'asignar_verificacion_firma': res = await asignarVerificacionFirma(ctx, input); break;
      case 'preparar_reporte_diario':    res = await prepararReporteDiario(ctx, input); break;
      default: return { contenido: JSON.stringify({ error: 'herramienta_desconocida' }), error: true };
    }
    // Fechas en formato largo y en hora de Montreal: el modelo repite lo que lee.
    return { contenido: JSON.stringify(fechasLegibles(res, ctx.lang)), error: false };
  } catch (e: any) {
    if (e instanceof ErrorHerramienta) {
      await registrar(ctx, nombre, null, input ?? {}, 'error', { codigo: e.codigo, mensaje: e.message });
      return { contenido: JSON.stringify(fechasLegibles({ error: e.codigo, mensaje: e.message, ...e.extra }, ctx.lang)), error: true };
    }
    console.error('herramienta', nombre, e);
    await registrar(ctx, nombre, null, input ?? {}, 'error', { mensaje: String(e?.message ?? e).slice(0, 300) });
    return { contenido: JSON.stringify({ error: 'error_interno' }), error: true };
  }
}

// ── Confirmación (sin modelo): ejecuta o descarta una propuesta ──────────────

export interface ResultadoConfirmacion {
  accion: AccionVM;
  mensaje_key: string;              // clave i18n del texto para la interfaz
  params?: Record<string, unknown>;
  enlaces: Enlace[];
}

export async function ejecutarAccionConfirmada(
  ctx: Ctx, accionId: string, decision: 'confirmar' | 'descartar',
): Promise<ResultadoConfirmacion> {
  const { data: a } = await ctx.db.from('asistente_accion').select('*')
    .eq('id', accionId).eq('usuario_id', ctx.userId).maybeSingle();
  if (!a || !a.requiere_confirmacion) throw new ErrorHerramienta('accion_no_encontrada', 'Acción no encontrada.');

  const vm = (estado: AccionVM['estado'], extra: Record<string, unknown> = {}): AccionVM => ({
    id: a.id, herramienta: a.herramienta, estado, requiere_confirmacion: true, datos: { ...a.parametros, ...extra },
  });

  // Idempotencia: confirmar dos veces devuelve lo que ya se hizo.
  if (a.estado === 'ejecutada') {
    return { accion: vm('ejecutada', a.resultado ?? {}), mensaje_key: 'ai_assistant.accion_ya_ejecutada', enlaces: [] };
  }
  if (a.estado !== 'propuesta') {
    return { accion: vm(a.estado), mensaje_key: 'ai_assistant.accion_no_vigente', enlaces: [] };
  }

  const marcar = async (estado: string, resultado: unknown) => {
    // Solo pasa de 'propuesta' a otro estado una vez (dos clics no ejecutan dos veces).
    const { data } = await ctx.db.from('asistente_accion')
      .update({ estado, resultado, actualizado_en: new Date().toISOString() })
      .eq('id', a.id).eq('estado', 'propuesta').select('id');
    return (data ?? []).length === 1;
  };

  if (decision === 'descartar') {
    await marcar('descartada', { por: 'usuario' });
    return { accion: vm('descartada'), mensaje_key: 'ai_assistant.accion_descartada', enlaces: [] };
  }

  const edadMin = (Date.now() - new Date(a.creado_en).getTime()) / 60000;
  if (edadMin > VIGENCIA_PROPUESTA_MIN) {
    await marcar('descartada', { por: 'caducada' });
    return { accion: vm('descartada'), mensaje_key: 'ai_assistant.accion_caducada', enlaces: [] };
  }

  if (a.herramienta !== 'preparar_reporte_diario') {
    throw new ErrorHerramienta('accion_no_soportada', 'Acción no soportada.');
  }

  // Reserva la acción antes de escribir: un segundo clic simultáneo no la ejecuta otra vez.
  const p = a.parametros as PropuestaReporte;
  const { data: reservada } = await ctx.db.from('asistente_accion')
    .update({ estado: 'ejecutada', actualizado_en: new Date().toISOString(), resultado: { en_curso: true } })
    .eq('id', a.id).eq('estado', 'propuesta').select('id');
  if ((reservada ?? []).length !== 1) {
    return { accion: vm('ejecutada'), mensaje_key: 'ai_assistant.accion_ya_ejecutada', enlaces: [] };
  }

  const fallo = async (motivo: string) => {
    await ctx.db.from('asistente_accion').update({ estado: 'rechazada', resultado: { motivo }, actualizado_en: new Date().toISOString() })
      .eq('id', a.id);
    return { accion: vm('rechazada', { motivo }), mensaje_key: 'ai_assistant.accion_rechazada', params: { motivo }, enlaces: [] };
  };

  // Revalidar con los permisos del usuario: rol, acceso y estado pueden haber cambiado.
  let r: any;
  try { r = await resumen(ctx, p.expediente_id); }
  catch { return fallo('Sin acceso al expediente.'); }
  const c = (r.contratos ?? []).find((x: any) => x.id === p.contrato_id);
  if (!c || !['firmado', 'en_ejecucion'].includes(c.estado) || !c.obra || ['completado', 'pausado'].includes(c.obra.estado)) {
    return fallo('El contrato ya no admite reportes (estado cambiado).');
  }
  if (!['constructor', 'administrador'].includes(r.rol)) return fallo('Sin permiso para registrar reportes en esta obra.');

  // Escribir con el JWT del usuario: RLS decide igual que en la pantalla.
  const { data: rep, error: eRep } = await ctx.dbUsuario.from('reporte_diario').upsert({
    seguimiento_id:        p.seguimiento_id,
    constructor_id:        p.constructor_id,
    fecha:                 p.fecha,
    hora_inicio:           p.hora_inicio,
    horas_trabajadas:      p.horas_trabajadas,
    porcentaje_avance_dia: p.porcentaje_avance_dia,
    servicio_id:           p.servicio_id,
    descripcion:           p.descripcion,
  }, { onConflict: 'seguimiento_id,fecha,servicio_id' }).select('id').single();
  if (eRep) return fallo(mensajeRpc(eRep));

  const { error: eDel } = await ctx.dbUsuario.from('reporte_actividad').delete().eq('reporte_id', rep.id);
  if (!eDel && p.actividad_ids.length) {
    await ctx.dbUsuario.from('reporte_actividad').insert(p.actividad_ids.map((id) => ({ reporte_id: rep.id, actividad_id: id })));
  }

  // Primer reporte sobre contrato firmado → en ejecución (RPC idempotente).
  if (c.estado === 'firmado') {
    const fn = r.rol === 'administrador' ? 'iniciar_ejecucion_contrato_admin' : 'iniciar_ejecucion_contrato';
    const { error: eIni } = await ctx.dbUsuario.rpc(fn, { p_contrato_id: c.id });
    if (eIni) console.error('iniciar_ejecucion', eIni);
  }

  const { data: seg } = await ctx.db.from('seguimiento_obra')
    .select('estado, porcentaje_avance, fecha_inicio_real').eq('id', p.seguimiento_id).single();
  const resultado = {
    reporte_id: rep.id, primer_reporte: p.primer_reporte, actualizado: !!p.actualiza_reporte_id,
    avance_obra: Number(seg?.porcentaje_avance ?? 0), obra_estado: seg?.estado, fecha_inicio_real: seg?.fecha_inicio_real,
  };
  await ctx.db.from('asistente_accion').update({ resultado, actualizado_en: new Date().toISOString() }).eq('id', a.id);

  return {
    accion: vm('ejecutada', resultado),
    mensaje_key: p.primer_reporte ? 'ai_assistant.reporte_guardado_primero' : 'ai_assistant.reporte_guardado',
    params: { numero: p.numero, fecha: p.fecha, avance: resultado.avance_obra },
    enlaces: [rutaObra(r.rol, r, c)],
  };
}

export { ErrorHerramienta };
