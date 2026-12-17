import { FaseObra, expedienteFinalizado, faseObra } from '../../shared/util/avance-expediente';

/**
 * Cartera viva del administrador: qué volumen de negocio hay en curso, en qué
 * etapa está y qué expedientes necesitan que alguien intervenga.
 *
 * Funciones puras: el servicio trae los datos y aquí se clasifican, con la hora
 * como parámetro para poder probarlo.
 */

// ── Umbrales ─────────────────────────────────────────────────────────────────

/** Una oferta sin respuesta del cliente pasa a excepción a las 72 h. */
export const HORAS_OFERTA = 72;
/** El cliente espera la estimación 24–48 h después de la visita (dashboard_client.matterport_pending). */
export const DIAS_ESTIMACION = 2;
/** Sin ningún cambio en este plazo, un expediente ya no «avanza correctamente». */
export const DIAS_PARADO = 14;

const ZONA = 'America/Toronto';
const MS_DIA = 86_400_000;

// ── Datos de entrada ─────────────────────────────────────────────────────────

export interface PersonaCartera {
  id:       string;
  nombre:   string;
  telefono: string | null;
  email:    string | null;
}

export interface ContratoPropio {
  archivo_id: string;
  nombre:     string;
  /** Ruta en el bucket de archivos. */
  ruta:       string;
  /** Un administrador ya lo revisó. Al reemplazarlo, el nuevo vuelve a false. */
  verificado: boolean;
}

export interface OfertaCartera {
  id:           string;
  estado:       string;
  precio:       number;
  servicios:    number;
  /** Desde cuándo está en su estado actual: creación o último cambio auditado. */
  desde:        string;
  creado_en:    string;
  fecha_inicio: string | null;
  constructor_id:     string;
  constructor_nombre: string;
  constructor_rbq:    string | null;
  /** El contrato que adjuntó el constructor: si se adjudica, ese es el contrato. */
  contrato_propio: ContratoPropio | null;
  eliminada:       boolean;
}

export interface ContratoCartera {
  id:          string;
  oferta_id:   string;
  estado:      string;
  precio:      number;
  tiene_pdf:   boolean;
  generado_en: string;
  firmado_en:  string | null;
  obra: {
    estado:            string;
    avance:            number;
    inicio_confirmado: string | null;
    actualizado_en:    string;
  } | null;
}

export interface ExpedienteCartera {
  id:             string;
  numero:         string;
  estado:         string;
  fecha_visita:   string | null;
  creado_en:      string;
  actualizado_en: string;
  cliente:        PersonaCartera;
  estimador:      { id: string; nombre: string } | null;
  estimacion:     { min: number | null; max: number | null; actualizado_en: string } | null;
  /** También las eliminadas: un contrato puede seguir vivo tras borrar su oferta. */
  ofertas:        OfertaCartera[];
  contratos:      ContratoCartera[];
}

// ── Reglas ───────────────────────────────────────────────────────────────────

export type Prioridad = 'critica' | 'alta' | 'media';
export type Situacion = 'documentacion' | 'contrato_vencido' | 'oferta_pendiente' | 'estimacion_retrasada' | 'parado';
export type Accion    = 'revisar' | 'intervenir' | 'contactar' | 'reasignar' | 'desbloquear';

export interface Regla { situacion: Situacion; prioridad: Prioridad; accion: Accion }

/** En el orden en que se atienden. */
export const REGLAS: readonly Regla[] = [
  { situacion: 'documentacion',        prioridad: 'critica', accion: 'revisar' },
  { situacion: 'contrato_vencido',     prioridad: 'critica', accion: 'intervenir' },
  { situacion: 'oferta_pendiente',     prioridad: 'alta',    accion: 'contactar' },
  { situacion: 'estimacion_retrasada', prioridad: 'media',   accion: 'reasignar' },
  { situacion: 'parado',               prioridad: 'media',   accion: 'desbloquear' },
];

export type CodigoMotivo =
  | 'contrato_constructor' | 'sin_rbq' | 'sin_pdf'
  | 'firma_vencida' | 'ofertas' | 'estimacion'
  | 'sin_movimiento' | 'espera_admin';

export interface Motivo {
  codigo: CodigoMotivo;
  ruta:   string[];
  constructor_nombre?: string;
  /** El contrato que hay que verificar (`contrato_constructor`). */
  contrato?: ContratoPropio;
  fecha?: string;
  dias?:  number;
  n?:     number;
  /** Próxima acción (claves de `resumen.accion`). */
  accion?: string;
}

export interface CasoCartera {
  id:         string;
  numero:     string;
  cliente:    PersonaCartera;
  estimador:  { id: string; nombre: string } | null;
  valor:      number | null;
  motivos:    Motivo[];
}

export type Etapa = 'por_estimar' | 'esperando_ofertas' | 'oferta_por_elegir' | 'por_firmar' | 'en_obra';
export const ETAPAS: readonly Etapa[] = ['por_estimar', 'esperando_ofertas', 'oferta_por_elegir', 'por_firmar', 'en_obra'];

export interface ResumenEtapa {
  etapa:       Etapa;
  expedientes: number;
  valor:       number;
  /** Expedientes sin importe conocido: no suman al volumen. */
  sinValor:    number;
  /** Expedientes con alguna excepción abierta. */
  conExcepcion: number;
}

export interface ProximaAccion {
  codigo: string;
  rol:    'cliente' | 'estimador' | 'constructor' | 'administrador' | null;
  nombre: string | null;
  ruta:   string[];
}

export interface CasoNormal {
  id:      string;
  numero:  string;
  cliente: PersonaCartera;
  etapa:   Etapa;
  valor:   number | null;
  proxima: ProximaAccion;
}

/** Lo que entró y lo que se firmó en un mes de Montreal. */
export interface MesCartera {
  /** AAAA-MM */
  mes:      string;
  creados:  number;
  ofertas:  number;
  firmados: number;
  importe:  number;
}

export interface Cartera {
  expedientes:  number;
  valor:        number;
  /** Contratos firmados o en ejecución. El resto del volumen aún no está comprometido. */
  valorFirmado: number;
  etapas:       ResumenEtapa[];
  obras:        { porFase: Partial<Record<FaseObra, number>>; avanceMedio: number | null };
  terminados:   { expedientes: number; valor: number };
  excepciones:  (Regla & { casos: CasoCartera[]; valor: number })[];
  /** Expedientes distintos con al menos una excepción. */
  conExcepcion: number;
  normales:     CasoNormal[];
  /** Vivos y terminados, del mes más antiguo al actual. Vacío si no hay ninguno. */
  mensual:      MesCartera[];
}

// ── Fechas ───────────────────────────────────────────────────────────────────

/** Día de Montreal, AAAA-MM-DD. */
export function diaMontreal(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONA }).format(d);
}

/** Días de calendario entre dos fechas AAAA-MM-DD. */
function diasEntre(desde: string, hasta: string): number {
  return Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / MS_DIA);
}

// ── Expediente suelto ────────────────────────────────────────────────────────

const CONTRATO_ACTIVO  = ['generado', 'firmado', 'en_ejecucion'];
const CONTRATO_FIRMADO = ['firmado', 'en_ejecucion'];

const activos = (e: ExpedienteCartera) => e.contratos.filter(c => CONTRATO_ACTIVO.includes(c.estado));

/** Ofertas que esperan la elección del cliente. Con el expediente adjudicado ya no hay nada que elegir. */
const pendientes = (e: ExpedienteCartera) =>
  e.estado === 'en_oferta' ? e.ofertas.filter(o => o.estado === 'pendiente' && !o.eliminada) : [];

export function etapaDe(e: ExpedienteCartera): Etapa {
  switch (e.estado) {
    case 'contratado': return 'en_obra';
    case 'adjudicado': return 'por_firmar';
    case 'en_oferta':  return pendientes(e).length ? 'oferta_por_elegir' : 'esperando_ofertas';
    case 'estimado':   return 'esperando_ofertas';
    default:           return 'por_estimar';
  }
}

/**
 * Lo que vale el expediente hoy, con el dato más firme que exista:
 * sus contratos activos; si no hay, la oferta más baja entre las que cubren más
 * servicios (las ofertas compiten entre sí, sumarlas inflaría el volumen); si
 * tampoco, el punto medio de la estimación. Null si aún no hay ningún importe.
 */
export function valorDe(e: ExpedienteCartera): number | null {
  const contratos = activos(e);
  if (contratos.length) return contratos.reduce((s, c) => s + c.precio, 0);

  const [mejor] = [...pendientes(e)].sort((a, b) => b.servicios - a.servicios || a.precio - b.precio);
  if (mejor) return mejor.precio;

  const { min, max } = e.estimacion ?? { min: null, max: null };
  if (min === null && max === null) return null;
  return ((min ?? max)! + (max ?? min)!) / 2;
}

/**
 * Próxima acción y quién la tiene. Mismo criterio que el RPC
 * `resumen_expediente`; aquí se calcula para toda la lista sin una llamada por
 * expediente.
 */
export function proximaAccion(e: ExpedienteCartera): ProximaAccion {
  const nombreConstructor = (c: ContratoCartera) => e.ofertas.find(o => o.id === c.oferta_id)?.constructor_nombre ?? null;
  const contrato = (c: ContratoCartera) => ['/admin/contract/edit', c.id];
  const obra     = (c: ContratoCartera) => ['/admin/construction-monitoring/monitoring', c.id];

  const candidatas = activos(e).map((c): [number, ProximaAccion] => {
    if (c.estado === 'generado') {
      return [1, { codigo: 'firmar_contrato', rol: 'cliente', nombre: e.cliente.nombre, ruta: contrato(c) }];
    }
    switch (faseObra(c.estado, c.obra?.estado)) {
      case 'no_iniciada': return [2, { codigo: 'primer_reporte', rol: 'constructor', nombre: nombreConstructor(c), ruta: obra(c) }];
      case 'por_cerrar':  return [3, { codigo: 'cerrar_contrato', rol: 'administrador', nombre: null, ruta: contrato(c) }];
      case 'pausada':     return [4, { codigo: 'reanudar_obra', rol: 'administrador', nombre: null, ruta: obra(c) }];
      default:            return [5, { codigo: 'reportar_avance', rol: 'constructor', nombre: nombreConstructor(c), ruta: obra(c) }];
    }
  }).sort((a, b) => a[0] - b[0]);
  if (candidatas.length) return candidatas[0][1];

  const estimar = ['/admin/to-estimate/edit', e.id];
  switch (etapaDe(e)) {
    case 'por_estimar':
      return e.estimador
        ? { codigo: 'completar_estimacion', rol: 'estimador', nombre: e.estimador.nombre, ruta: estimar }
        : { codigo: 'tomar_expediente', rol: 'estimador', nombre: null, ruta: estimar };
    case 'esperando_ofertas':
      return { codigo: 'esperar_ofertas', rol: 'constructor', nombre: null, ruta: estimar };
    case 'oferta_por_elegir':
      return { codigo: 'elegir_oferta', rol: 'cliente', nombre: e.cliente.nombre, ruta: ['/admin/offer/edit', e.id] };
    default:
      return { codigo: 'cerrado', rol: null, nombre: null, ruta: ['/admin/file/edit', e.id] };
  }
}

/**
 * Días sin que nada cambie en el expediente. Si todavía se espera una fecha
 * futura (la visita o el inicio de la obra), el plazo no ha empezado: un
 * contrato firmado hoy para empezar en dos meses no está parado.
 */
function diasSinMovimiento(e: ExpedienteCartera, ahora: Date): number {
  const marcas: (string | null | undefined)[] = [
    e.creado_en, e.actualizado_en, e.estimacion?.actualizado_en,
    ...e.ofertas.map(o => o.desde),
    ...e.contratos.flatMap(c => [c.generado_en, c.firmado_en, c.obra?.actualizado_en]),
  ];
  let ultimo = marcas.filter((m): m is string => !!m)
    .map(m => diaMontreal(new Date(m)))
    .reduce((a, b) => (a > b ? a : b));

  const esperadas: (string | null | undefined)[] = activos(e).length
    ? activos(e).map(c => c.obra?.inicio_confirmado ?? e.ofertas.find(o => o.id === c.oferta_id)?.fecha_inicio)
    : etapaDe(e) === 'por_estimar' ? [e.fecha_visita?.slice(0, 10)] : [];
  for (const f of esperadas) if (f && f > ultimo) ultimo = f;

  return diasEntre(ultimo, diaMontreal(ahora));
}

/** Motivos del expediente para cada situación (sin la de «parado», que depende de las demás). */
function motivosDe(e: ExpedienteCartera, ahora: Date): Partial<Record<Situacion, Motivo[]>> {
  const hoy = diaMontreal(ahora);
  const doc: Motivo[] = [], vencidos: Motivo[] = [];
  const sinRbq = new Map<string, string>();

  const revisarRbq = (o: OfertaCartera | undefined) => {
    if (o && !o.constructor_rbq?.trim()) sinRbq.set(o.constructor_id, o.constructor_nombre);
  };

  for (const o of pendientes(e)) {
    if (o.contrato_propio && !o.contrato_propio.verificado) {
      doc.push({ codigo: 'contrato_constructor', contrato: o.contrato_propio, constructor_nombre: o.constructor_nombre, ruta: ['/admin/offer/edit', e.id] });
    }
    revisarRbq(o);
  }

  for (const c of activos(e)) {
    const o = e.ofertas.find(x => x.id === c.oferta_id);
    const nombre = o?.constructor_nombre;
    const ruta = ['/admin/contract/edit', c.id];
    if (c.estado === 'generado') {
      if (o?.contrato_propio) {
        if (!o.contrato_propio.verificado) {
          doc.push({ codigo: 'contrato_constructor', contrato: o.contrato_propio, constructor_nombre: nombre, ruta });
        }
      } else if (!c.tiene_pdf) {
        doc.push({ codigo: 'sin_pdf', constructor_nombre: nombre, ruta });
      }
      if (o?.fecha_inicio && o.fecha_inicio < hoy) {
        vencidos.push({ codigo: 'firma_vencida', constructor_nombre: nombre, fecha: o.fecha_inicio, ruta });
      }
    }
    revisarRbq(o);
  }

  for (const [id, nombre] of sinRbq) {
    doc.push({ codigo: 'sin_rbq', constructor_nombre: nombre, ruta: ['/admin/user/edit', id] });
  }

  const tardias = pendientes(e)
    .map(o => ahora.getTime() - Date.parse(o.desde))
    .filter(ms => ms >= HORAS_OFERTA * 3_600_000);
  const ofertas: Motivo[] = tardias.length
    ? [{ codigo: 'ofertas', n: tardias.length, dias: Math.floor(Math.max(...tardias) / MS_DIA), ruta: ['/admin/offer/edit', e.id] }]
    : [];

  // `fecha_visita` se guarda como hora local sin convertir: el día es el del texto.
  const visita = e.fecha_visita?.slice(0, 10);
  const estimacion: Motivo[] = etapaDe(e) === 'por_estimar' && visita && diasEntre(visita, hoy) > DIAS_ESTIMACION
    ? [{ codigo: 'estimacion', fecha: visita, ruta: ['/admin/to-estimate/edit', e.id] }]
    : [];

  return { documentacion: doc, contrato_vencido: vencidos, oferta_pendiente: ofertas, estimacion_retrasada: estimacion };
}

// ── Evolución ────────────────────────────────────────────────────────────────

const MESES_MIN = 6;
const MESES_MAX = 12;

const mesDe = (ts: string) => diaMontreal(new Date(ts)).slice(0, 7);

/** El mes AAAA-MM situado `n` meses antes. */
function mesesAntes(mes: string, n: number): string {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1 - n, 1)).toISOString().slice(0, 7);
}

/**
 * Actividad por mes con los mismos expedientes que el resto del panel: lo
 * firmado aquí cuadra con «firmado» + «terminado». Desde el primer mes con
 * datos, entre 6 y 12 meses; los meses sin nada salen a cero, no desaparecen.
 */
function porMes(todos: readonly ExpedienteCartera[], ahora: Date): MesCartera[] {
  const creados  = todos.map(e => mesDe(e.creado_en));
  const ofertas  = todos.flatMap(e => e.ofertas).filter(o => !o.eliminada).map(o => mesDe(o.creado_en));
  const firmados = todos.flatMap(e => e.contratos)
    .filter(c => c.firmado_en && [...CONTRATO_FIRMADO, 'completado'].includes(c.estado))
    .map(c => ({ mes: mesDe(c.firmado_en!), precio: c.precio }));
  if (!creados.length) return [];

  const actual  = mesDe(ahora.toISOString());
  const primero = creados.reduce((a, b) => (a < b ? a : b));
  const meses: MesCartera[] = [];
  for (let i = 0; i < MESES_MAX; i++) {
    const mes = mesesAntes(actual, i);
    if (i >= MESES_MIN && mes < primero) break;
    const delMes = firmados.filter(f => f.mes === mes);
    meses.unshift({
      mes,
      creados:  creados.filter(m => m === mes).length,
      ofertas:  ofertas.filter(m => m === mes).length,
      firmados: delMes.length,
      importe:  suma(delMes.map(f => f.precio)),
    });
  }
  return meses;
}

// ── Cartera ──────────────────────────────────────────────────────────────────

const suma = (valores: (number | null)[]) => valores.reduce<number>((s, v) => s + (v ?? 0), 0);

export function clasificarCartera(todos: readonly ExpedienteCartera[], ahora: Date): Cartera {
  const terminados = todos.filter(e => expedienteFinalizado(e.estado, e.contratos));
  const vivos      = todos.filter(e => !expedienteFinalizado(e.estado, e.contratos));

  const casos: Record<Situacion, CasoCartera[]> = {
    documentacion: [], contrato_vencido: [], oferta_pendiente: [], estimacion_retrasada: [], parado: [],
  };
  const normales: CasoNormal[] = [];
  const conExcepcion = new Set<string>();

  for (const e of vivos) {
    const valor = valorDe(e);
    const anadir = (s: Situacion, motivos: Motivo[]) => {
      casos[s].push({ id: e.id, numero: e.numero, cliente: e.cliente, estimador: e.estimador, valor, motivos });
      conExcepcion.add(e.id);
    };

    for (const [s, motivos] of Object.entries(motivosDe(e, ahora)) as [Situacion, Motivo[]][]) {
      if (motivos.length) anadir(s, motivos);
    }
    if (conExcepcion.has(e.id)) continue;

    // Sin otra causa: avanza solo si el turno es de otro y algo se ha movido.
    const proxima = proximaAccion(e);
    const dias    = diasSinMovimiento(e, ahora);
    if (proxima.rol === 'administrador') {
      anadir('parado', [{ codigo: 'espera_admin', accion: proxima.codigo, ruta: proxima.ruta }]);
    } else if (dias >= DIAS_PARADO) {
      anadir('parado', [{ codigo: 'sin_movimiento', accion: proxima.codigo, dias, ruta: proxima.ruta }]);
    } else {
      normales.push({ id: e.id, numero: e.numero, cliente: e.cliente, etapa: etapaDe(e), valor, proxima });
    }
  }

  const porValor = (a: { valor: number | null }, b: { valor: number | null }) => (b.valor ?? -1) - (a.valor ?? -1);
  normales.sort(porValor);

  const contratosVivos = vivos.flatMap(e => e.contratos);
  const porFase: Partial<Record<FaseObra, number>> = {};
  const avances: number[] = [];
  for (const c of contratosVivos.filter(x => CONTRATO_FIRMADO.includes(x.estado))) {
    const f = faseObra(c.estado, c.obra?.estado);
    if (!f) continue;
    porFase[f] = (porFase[f] ?? 0) + 1;
    if (f === 'en_curso') avances.push(c.obra?.avance ?? 0);
  }

  return {
    expedientes:  vivos.length,
    valor:        suma(vivos.map(valorDe)),
    valorFirmado: suma(contratosVivos.filter(c => CONTRATO_FIRMADO.includes(c.estado)).map(c => c.precio)),
    etapas: ETAPAS.map(etapa => {
      const deEtapa = vivos.filter(e => etapaDe(e) === etapa);
      const valores = deEtapa.map(valorDe);
      return {
        etapa,
        expedientes:  deEtapa.length,
        valor:        suma(valores),
        sinValor:     valores.filter(v => v === null).length,
        conExcepcion: deEtapa.filter(e => conExcepcion.has(e.id)).length,
      };
    }),
    obras: { porFase, avanceMedio: avances.length ? Math.round(suma(avances) / avances.length) : null },
    terminados: {
      expedientes: terminados.length,
      valor: suma(terminados.flatMap(e => e.contratos).filter(c => c.estado === 'completado').map(c => c.precio)),
    },
    excepciones: REGLAS.map(r => ({
      ...r,
      casos: casos[r.situacion].sort(porValor),
      valor: suma(casos[r.situacion].map(c => c.valor)),
    })),
    conExcepcion: conExcepcion.size,
    normales,
    mensual: porMes(todos, ahora),
  };
}
