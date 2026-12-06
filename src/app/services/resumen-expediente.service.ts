import { Injectable, inject } from '@angular/core';
import { AuthSupabaseService } from './auth-supabase.service';

/**
 * Ficha común del expediente: lo que devuelve el RPC `resumen_expediente`.
 *
 * La base decide qué ve cada rol (el constructor no ve al cliente hasta tener
 * contrato) y cuál es la próxima acción y quién la tiene. La interfaz solo
 * pinta y enlaza: no recalcula estados.
 */

export type RolExpediente = 'cliente' | 'estimador' | 'constructor' | 'administrador';

interface ConResponsable {
  responsable_rol?:    RolExpediente | null;
  responsable_id?:     string | null;
  responsable_nombre?: string | null;
}

export interface ProximaAccion extends ConResponsable {
  codigo:       string;
  contrato_id?: string | null;
  /** Quien consulta puede hacerla él mismo. */
  puedo?:       boolean;
}

export interface Faltante extends ConResponsable {
  codigo:       string;
  contrato_id?: string | null;
}

export interface TareaExpediente {
  id:                string;
  tipo:              'verificar_firma';
  estado:            'abierta' | 'hecha' | 'cancelada';
  origen:            'manual' | 'asistente';
  creado_en:         string;
  contrato_id:       string | null;
  asignado_id:       string;
  asignado_nombre:   string | null;
  creado_por_nombre: string | null;
}

export interface ObraResumen {
  id:                      string;
  estado:                  'no_iniciado' | 'en_progreso' | 'pausado' | 'completado';
  porcentaje:              number;
  reportes:                number;
  ultimo_reporte:          string | null;
  /** La fija el constructor antes de empezar. */
  fecha_inicio_confirmada: string | null;
  /** La fija el primer reporte diario. */
  fecha_inicio_real:       string | null;
  fecha_fin_real:          string | null;
}

export interface ContratoResumen {
  id:                 string;
  estado:             'generado' | 'firmado' | 'en_ejecucion' | 'completado' | 'cancelado' | 'archivado';
  precio_final:       number;
  generado_en:        string;
  firmado_en:         string | null;
  tiene_pdf:          boolean;
  constructor_id:     string;
  constructor_nombre: string;
  oferta: {
    id:                     string;
    /** La propone el constructor en su oferta: no es una fecha de obra. */
    fecha_inicio_propuesta: string | null;
    plazo_min:              number | null;
    plazo_max:              number | null;
    garantia_anos:          number | null;
  };
  obra:            ObraResumen | null;
  proxima_accion:  ProximaAccion | null;
}

export interface Imprevisto {
  codigo:              string;
  titulo_es:           string;
  titulo_en:           string;
  titulo_fr:           string;
  ficha_codigo:        string | null;
  requiere_aprobacion: boolean;
}

export interface FichaNormativa {
  codigo:    string;
  titulo_es: string;
  titulo_en: string;
  titulo_fr: string;
}

export interface ResumenExpediente {
  rol: RolExpediente;
  expediente: {
    id:              string;
    numero:          string;
    estado:          string;
    estado_anterior: string | null;
    archivado_en:    string | null;
    fecha_visita:    string | null;
    servicio_id:     number | null;
    servicio:        { es: string; en: string; fr: string } | null;
  };
  cliente:    { id: string; nombre: string } | null;
  estimador:  { id: string; nombre: string } | null;
  estimacion: {
    costo_min:         number | null;
    costo_max:         number | null;
    estimador_id:      string | null;
    fecha_visita_real: string | null;
  } | null;
  ofertas: {
    total:      number;
    pendientes: number;
    aceptadas:  number;
    mia:        { id: string; estado: string; precio: number } | null;
  };
  contratos:          ContratoResumen[];
  proxima_accion:     ProximaAccion;
  faltantes:          Faltante[];
  tareas:             TareaExpediente[];
  imprevistos:        Imprevisto[];
  fichas:             FichaNormativa[];
  senales_imprevisto: number;
}

/** Destino de un enlace profundo: ruta y, si hace falta, query params. */
export interface Destino {
  ruta:   string;
  query?: Record<string, string>;
}

/** Error de permisos del RPC (42501): quien consulta no participa. */
export class SinAccesoExpediente extends Error {}

// ── Rutas por rol ────────────────────────────────────────────────────────────
// Las mismas que usa el asistente (supabase/functions/asistente-ia/herramientas.ts):
// un enlace del chat y uno de la ficha llevan al mismo sitio.

export function destinoExpediente(r: ResumenExpediente): Destino {
  const e = r.expediente;
  switch (r.rol) {
    case 'cliente':       return { ruta: `/client/file/my-file/${e.id}` };
    case 'administrador': return { ruta: `/admin/file/edit/${e.id}` };
    case 'estimador':
      return {
        ruta: e.estado === 'nuevo'         ? `/estimator/file-to-be-estimated/${e.id}`
            : e.estado === 'en_estimacion' ? `/estimator/file-under-estimation/${e.id}`
            :                                `/estimator/estimated-file/${e.id}`,
      };
    default:
      return { ruta: r.ofertas.mia ? `/builder/my-offer/${r.ofertas.mia.id}` : `/builder/make-offer/${e.id}` };
  }
}

export function destinoContrato(r: ResumenExpediente, c: ContratoResumen): Destino {
  switch (r.rol) {
    case 'cliente':       return { ruta: '/client/contracts', query: { contrato: c.id } };
    case 'administrador': return { ruta: `/admin/contract/edit/${c.id}` };
    case 'estimador':     return { ruta: `/estimator/estimated-file/${r.expediente.id}` };
    default:
      return c.estado === 'generado'
        ? { ruta: `/builder/my-offer/${c.oferta.id}` }
        : { ruta: `/builder/construction-monitoring/monitoring/${c.id}` };
  }
}

export function destinoObra(r: ResumenExpediente, c: ContratoResumen): Destino {
  switch (r.rol) {
    case 'constructor':   return { ruta: `/builder/construction-monitoring/monitoring/${c.id}` };
    case 'administrador': return { ruta: `/admin/construction-monitoring/monitoring/${c.id}` };
    case 'estimador':     return { ruta: `/estimator/construction-monitoring/monitoring/${c.id}` };
    default:              return { ruta: '/client/construction-monitoring/list', query: { contrato: c.id } };
  }
}

/**
 * A dónde lleva una acción o un faltante para quien consulta. Null cuando no
 * hay pantalla útil para ese rol (le toca a otro y no tiene nada que abrir).
 */
export function destinoCodigo(r: ResumenExpediente, codigo: string, contratoId?: string | null): Destino | null {
  const c = contratoId ? r.contratos.find(x => x.id === contratoId) ?? null : null;
  const e = r.expediente;
  switch (codigo) {
    case 'firmar_contrato':
    case 'firma_cliente':
    case 'cerrar_contrato':
    case 'cierre_contrato':
    case 'pdf_contrato':
      return c ? destinoContrato(r, c) : null;
    case 'primer_reporte':
    case 'reportar_avance':
    case 'reanudar_obra':
    case 'fecha_inicio_confirmada':
      return c ? destinoObra(r, c) : null;
    case 'elegir_oferta':
      return r.rol === 'cliente' ? { ruta: `/client/builder-offer/${e.id}` } : destinoExpediente(r);
    case 'tomar_expediente':
    case 'completar_estimacion':
    case 'esperar_ofertas':
    case 'archivado':
      return destinoExpediente(r);
    default:
      return null;
  }
}

@Injectable({ providedIn: 'root' })
export class ResumenExpedienteService {
  private auth = inject(AuthSupabaseService);

  // Los RPC nuevos aún no están en los tipos generados de la base.
  private rpc<T>(fn: string, args: Record<string, unknown>): Promise<{ data: T | null; error: { code?: string; message: string } | null }> {
    return (this.auth.client as unknown as {
      rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: T | null; error: { code?: string; message: string } | null }>;
    }).rpc(fn, args);
  }

  async resumen(expedienteId: string): Promise<ResumenExpediente> {
    const { data, error } = await this.rpc<ResumenExpediente>('resumen_expediente', { p_expediente_id: expedienteId });
    if (error) {
      if (error.code === '42501') throw new SinAccesoExpediente(error.message);
      throw new Error(error.message);
    }
    if (!data) throw new SinAccesoExpediente('sin datos');
    return data;
  }

  /** El constructor del contrato (o un admin) fija la fecha en que empezará. */
  async confirmarFechaInicio(contratoId: string, fecha: string): Promise<void> {
    const { error } = await this.rpc('confirmar_fecha_inicio', { p_contrato_id: contratoId, p_fecha: fecha });
    if (error) throw new Error(error.message);
  }

  /** Admin o estimador del expediente. Idempotente: si ya hay una abierta, la devuelve. */
  async asignarVerificacionFirma(contratoId: string): Promise<{ nueva: boolean; asignado_nombre?: string }> {
    const { data, error } = await this.rpc<{ nueva: boolean; asignado_nombre?: string }>(
      'asignar_verificacion_firma', { p_contrato_id: contratoId, p_origen: 'manual' });
    if (error) throw new Error(error.message);
    return data ?? { nueva: false };
  }
}
