import { Injectable, inject } from '@angular/core';
import { AuthSupabaseService } from '../../services/auth-supabase.service';
import { matterportThumbFromTour } from '../../shared/util/matterport';
import { Cartera, ContratoPropio, ExpedienteCartera, PersonaCartera, clasificarCartera } from './cartera';

export interface TimelineEvent {
  id:         string;
  timestamp:  string;
  tipo:       'expediente' | 'estimacion' | 'oferta' | 'contrato' | 'obra';
  descKey:    string;
  precio?:    string;
  autor:      string;
  referencia: string;
  entityId?:  string;
  avance?:    number;   // % de avance del servicio del parte (eventos tipo 'obra')
  /** Servicio del parte (eventos tipo 'obra'): el % es el de este servicio. */
  servicio?:  { nombre_es: string; nombre_en: string | null; nombre_fr: string | null };
  estadoObra?: string;  // estado del seguimiento (eventos tipo 'obra')
  foto?:      string;   // miniatura del tour 3D (Matterport) del expediente
}

@Injectable({ providedIn: 'root' })
export class AdminDashboardService {
  private auth = inject(AuthSupabaseService);
  private get db() { return this.auth.client; }

  /**
   * Cartera viva clasificada: volumen por etapa, excepciones y lo que avanza.
   * Una sola consulta con todo embebido; los archivados no son negocio vivo y
   * no se traen. Un fallo se propaga: un cero por error de lectura diría «todo
   * en orden» justo cuando no se sabe.
   */
  async getCartera(): Promise<Cartera> {
    const ahora = new Date();
    const { data, error } = await this.db
      .from('expediente')
      .select(`
        id, numero, estado, fecha_visita, creado_en, actualizado_en,
        cliente:cliente_id ( id, nombre, apellido, telefono, email ),
        estimador:estimador_id ( id, nombre, apellido ),
        estimacion ( costo_estimado, costo_estimado_max, actualizado_en ),
        ofertas:oferta (
          id, estado, precio, servicio_ids, fecha_inicio, creado_en, eliminada_en,
          constructor:constructor_id ( id, nombre, apellido, compania_nombre, rbq ),
          archivos:archivo ( id, es_contrato, nombre_archivo, url_storage, verificacion:archivo_verificacion ( archivo_id ) )
        ),
        contratos:contrato (
          id, oferta_id, estado, precio_final, url_pdf, generado_en, firmado_en,
          obra:seguimiento_obra ( estado, porcentaje_avance, fecha_inicio_confirmada, actualizado_en )
        )
      `)
      .not('estado', 'in', '(archivado,cancelado)')
      .order('creado_en', { ascending: false });
    if (error) throw new Error(error.message);
    const filas = (data ?? []) as unknown as any[];

    const desde = await this.ultimosCambios(
      filas.flatMap(e => e.ofertas).filter(o => o.estado === 'pendiente' && !o.eliminada_en).map(o => o.id),
    );
    return clasificarCartera(filas.map(e => this.aCartera(e, desde)), ahora);
  }

  /**
   * Último cambio de estado auditado de cada oferta. `oferta.actualizado_en` no
   * sirve para contar las 72 h (ningún trigger lo mueve): sin esto, una oferta
   * reactivada hoy saldría con los días desde que se creó.
   */
  private async ultimosCambios(ofertaIds: string[]): Promise<Map<string, string>> {
    const ultimos = new Map<string, string>();
    if (!ofertaIds.length) return ultimos;
    const { data, error } = await this.db
      .from('oferta_auditoria' as never)
      .select('oferta_id, creado_en')
      .in('oferta_id', ofertaIds)
      .order('creado_en', { ascending: true });
    if (error) throw new Error(error.message);
    for (const a of (data ?? []) as unknown as { oferta_id: string; creado_en: string }[]) {
      ultimos.set(a.oferta_id, a.creado_en);
    }
    return ultimos;
  }

  private aCartera(e: any, desde: Map<string, string>): ExpedienteCartera {
    // PostgREST devuelve objeto o lista según cómo deduzca la relación 1 a 1.
    const uno    = (v: any) => (Array.isArray(v) ? v[0] : v) ?? null;
    const num    = (v: any) => (v == null ? null : Number(v));
    const nombre = (p: any) => `${p?.nombre ?? ''} ${p?.apellido ?? ''}`.trim() || '—';
    const est    = uno(e.estimacion);
    const cliente: PersonaCartera = {
      id: e.cliente?.id ?? '', nombre: nombre(e.cliente),
      telefono: e.cliente?.telefono || null, email: e.cliente?.email || null,
    };

    const propios = new Map<string, ContratoPropio>();
    for (const o of e.ofertas) {
      const a = o.archivos.find((x: any) => x.es_contrato);
      if (a) propios.set(o.id, { archivo_id: a.id, nombre: a.nombre_archivo, ruta: a.url_storage, verificado: !!uno(a.verificacion) });
    }
    return {
      id: e.id, numero: e.numero, estado: e.estado, fecha_visita: e.fecha_visita,
      creado_en: e.creado_en, actualizado_en: e.actualizado_en,
      cliente,
      estimador:  e.estimador ? { id: e.estimador.id, nombre: nombre(e.estimador) } : null,
      estimacion: est ? { min: num(est.costo_estimado), max: num(est.costo_estimado_max), actualizado_en: est.actualizado_en } : null,
      ofertas: e.ofertas.map((o: any) => ({
        id: o.id, estado: o.estado, precio: Number(o.precio), servicios: o.servicio_ids?.length ?? 0,
        desde: desde.get(o.id) ?? o.creado_en, creado_en: o.creado_en, fecha_inicio: o.fecha_inicio,
        constructor_id:     o.constructor?.id ?? '',
        constructor_nombre: o.constructor?.compania_nombre?.trim() || nombre(o.constructor),
        constructor_rbq:    o.constructor?.rbq ?? null,
        contrato_propio: propios.get(o.id) ?? null, eliminada: !!o.eliminada_en,
      })),
      contratos: e.contratos.map((c: any) => {
        const obra = uno(c.obra);
        return {
          id: c.id, oferta_id: c.oferta_id, estado: c.estado, precio: Number(c.precio_final),
          tiene_pdf: !!c.url_pdf || propios.has(c.oferta_id),
          generado_en: c.generado_en, firmado_en: c.firmado_en,
          obra: obra && {
            estado: obra.estado, avance: Number(obra.porcentaje_avance ?? 0),
            inicio_confirmado: obra.fecha_inicio_confirmada, actualizado_en: obra.actualizado_en,
          },
        };
      }),
    };
  }

  async getTimeline(): Promise<TimelineEvent[]> {
    const [expsR, estsR, ofersR, ctrsR, repsR, toursR] = await Promise.all([
      this.db
        .from('expediente')
        .select('id, numero, creado_en, cliente:cliente_id(nombre, apellido)')
        .order('creado_en', { ascending: false })
        .limit(25),
      this.db
        .from('estimacion')
        .select('id, creado_en, expediente:expediente_id(id, numero), estimador:estimador_id(nombre, apellido)')
        .order('creado_en', { ascending: false })
        .limit(25),
      this.db
        .from('oferta')
        .select('id, precio, creado_en, expediente:expediente_id(id, numero), constructor:constructor_id(nombre, apellido)')
        .order('creado_en', { ascending: false })
        .limit(25),
      this.db
        .from('contrato')
        .select('id, estado, generado_en, firmado_en, expediente:expediente_id(numero), cliente:cliente_id(nombre, apellido)')
        .order('generado_en', { ascending: false })
        .limit(25),
      this.db
        .from('reporte_diario')
        .select('id, creado_en, porcentaje_acumulado, servicio:servicio_id(nombre_es, nombre_en, nombre_fr), constructor:constructor_id(nombre, apellido), seguimiento:seguimiento_id(estado, contrato_id, expediente:expediente_id(numero))')
        .order('creado_en', { ascending: false })
        .limit(25),
      this.db
        .from('estimacion')
        .select('url_tour, expediente:expediente_id(numero)'),
    ]);

    // Miniatura del tour 3D (Matterport) por número de expediente.
    const tourPorNumero = new Map<string, string>();
    for (const t of (toursR.data ?? []) as any[]) {
      const exp = Array.isArray(t.expediente) ? t.expediente[0] : t.expediente;
      const numero = exp?.numero;
      if (!numero) continue;
      const thumb = matterportThumbFromTour(t.url_tour);
      if (thumb) tourPorNumero.set(numero, thumb);
    }

    const events: TimelineEvent[] = [];
    const fmtPrecio = (v: number) =>
      new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 }).format(v);
    const nombre = (p: any) => (p ? `${p.nombre ?? ''} ${p.apellido ?? ''}`.trim() || '—' : '—');

    for (const e of (expsR.data ?? []) as any[]) {
      events.push({
        id: `exp-${e.id}`, timestamp: e.creado_en, tipo: 'expediente',
        descKey: 'admin_dashboard.tl_event_exp_created',
        autor: nombre(e.cliente), referencia: e.numero,
        entityId: e.id,
      });
    }

    for (const e of (estsR.data ?? []) as any[]) {
      const exp = Array.isArray(e.expediente) ? e.expediente[0] : e.expediente;
      events.push({
        id: `est-${e.id}`, timestamp: e.creado_en, tipo: 'estimacion',
        descKey: 'admin_dashboard.tl_event_est_created',
        autor: nombre(e.estimador), referencia: exp?.numero ?? '—',
        entityId: exp?.id,   // → /admin/to-estimate/edit/:expedienteId
      });
    }

    for (const o of (ofersR.data ?? []) as any[]) {
      const exp = Array.isArray(o.expediente) ? o.expediente[0] : o.expediente;
      events.push({
        id: `ofe-${o.id}`, timestamp: o.creado_en, tipo: 'oferta',
        descKey: 'admin_dashboard.tl_event_ofe_sent',
        precio: fmtPrecio(o.precio ?? 0),
        autor: nombre(o.constructor), referencia: exp?.numero ?? '—',
        entityId: exp?.id,   // → /admin/offer/edit/:expedienteId
      });
    }

    for (const c of (ctrsR.data ?? []) as any[]) {
      const autor = nombre(c.cliente);
      const ref   = c.expediente?.numero ?? '—';
      events.push({
        id: `ctr-gen-${c.id}`, timestamp: c.generado_en, tipo: 'contrato',
        descKey: 'admin_dashboard.tl_event_ctr_generated', autor, referencia: ref,
        entityId: c.id,   // → /admin/contract/edit/:contratoId
      });
      if (c.firmado_en) {
        events.push({
          id: `ctr-firm-${c.id}`, timestamp: c.firmado_en, tipo: 'contrato',
          descKey: 'admin_dashboard.tl_event_ctr_signed', autor, referencia: ref,
          entityId: c.id,
        });
      }
    }

    for (const r of (repsR.data ?? []) as any[]) {
      const seg = Array.isArray(r.seguimiento) ? r.seguimiento[0] : r.seguimiento;
      const exp = seg ? (Array.isArray(seg.expediente) ? seg.expediente[0] : seg.expediente) : null;
      events.push({
        id: `rep-${r.id}`, timestamp: r.creado_en, tipo: 'obra',
        descKey: 'admin_dashboard.tl_event_obra_report',
        autor: nombre(r.constructor), referencia: exp?.numero ?? '—',
        // Acumulado del servicio del parte: cada servicio avanza por su cuenta.
        avance: Math.round(r.porcentaje_acumulado ?? 0),
        servicio: (Array.isArray(r.servicio) ? r.servicio[0] : r.servicio) ?? undefined,
        estadoObra: seg?.estado ?? undefined,
        entityId: seg?.contrato_id,   // → /admin/construction-monitoring/monitoring/:contratoId
      });
    }

    // Adjunta la miniatura del expediente (por número) a cada evento que la tenga.
    for (const ev of events) {
      const foto = tourPorNumero.get(ev.referencia);
      if (foto) ev.foto = foto;
    }

    return events.sort((a, b) =>
      new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }
}
