import {
  ChangeDetectionStrategy, Component, ElementRef, OnInit,
  computed, inject, signal, viewChild,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../services/auth-supabase.service';
import { ExpedienteService } from '../../services/expediente.service';
import { ArchivoService } from '../../services/archivo.service';
import { DocumentosClienteService, ArchivoVM } from '../../services/documentos-cliente.service';
import { EstimacionService } from '../../services/estimacion.service';
import { ContratoService } from '../../services/contrato.service';
import { ArchivoRow, ContratoObraResumen, ContratoPanelCliente, ExpedienteCliente, ExpedienteVistaCliente } from '../../models';
import { avanceContratacion, expedienteFinalizado } from '../../shared/util/avance-expediente';
import { ResumenExpedienteComponent } from '../../shared/ui/resumen-expediente/resumen-expediente.component';
import { ContratosExpedienteComponent } from '../../shared/ui/contratos-expediente/contratos-expediente.component';
import { AvisoFotos, FotosExpedienteComponent } from '../../shared/ui/fotos-expediente/fotos-expediente.component';
import { FILE_LIMITS, validateFile } from '../../shared/validators/file.validator';
import { VideoFichaComponent } from '../../shared/ui/presentacion-videos/video-ficha.component';
import { OfertaHistorialItem } from '../../services/expediente.service';

// ── 5 fases HASTA EL CONTRATO (no incluyen la obra) ──────────────────────────
// La última es la firma: `adjudicado` la deja activa (contrato por firmar) y
// solo `contratado` la marca hecha. El avance de obra va en su propia tarjeta.

export const FASES = [
  { key: 'nuevo',         icon: 'bi-inbox',             label: 'state.nuevo'                  },
  { key: 'en_estimacion', icon: 'bi-search',            label: 'state.en_estimacion'          },
  { key: 'estimado',      icon: 'bi-clipboard-check',   label: 'state.estimado'               },
  { key: 'en_oferta',     icon: 'bi-chat-square-quote', label: 'state.en_oferta'              },
  { key: 'contratado',    icon: 'bi-pen',               label: 'dashboard_client.fase_firmado' },
] as const;

// Fase activa (1-based). `contratado` = 6: las cinco hechas. Cancelado → 0.
const FASE_MAP: Record<string, number> = {
  nuevo:         1,
  en_estimacion: 2,
  estimado:      3,
  en_oferta:     4,
  adjudicado:    5,
  contratado:    6,
  cancelado:     0,
  archivado:     0,
};

// Token-based CSS class per estado
const ESTADO_CLASE: Record<string, string> = {
  nuevo:         'estado-badge--nuevo',
  en_estimacion: 'estado-badge--en-estimacion',
  estimado:      'estado-badge--estimado',
  en_oferta:     'estado-badge--en-oferta',
  adjudicado:    'estado-badge--adjudicado',
  contratado:    'estado-badge--contratado',
  cancelado:     'estado-badge--cancelado',
  archivado:     'badge-archivado',
};

// Último hito de un contrato según su estado. Fechado con `actualizado_en`:
// la base no guarda cuándo empezó la ejecución ni cuándo terminó.
const CONTRATO_EVENTO_FIN: Record<string, { tipo: string; icon: string; titulo: string }> = {
  en_ejecucion: { tipo: 'ejecucion_iniciada',  icon: 'bi-play-circle', titulo: 'timeline.execution_started'  },
  completado:   { tipo: 'contrato_completado', icon: 'bi-check2-all',  titulo: 'timeline.contract_completed' },
  cancelado:    { tipo: 'contrato_cancelado',  icon: 'bi-x-circle',    titulo: 'timeline.contract_cancelled' },
  archivado:    { tipo: 'contrato_archivado',  icon: 'bi-archive',     titulo: 'timeline.contract_archived' },
};

export interface TimelineEvento {
  fecha:      string;
  icon:       string;
  titulo:     string;
  subtitulo?: string;
  tipo:       string;
}

// Priority sort: most urgent states first
function estadoPriority(e: ExpedienteCliente): number {
  const p: Record<string, number> = {
    en_oferta: 0, adjudicado: 1, en_estimacion: 2,
    estimado: 3, nuevo: 4, contratado: 5, cancelado: 6,
  };
  return p[e.estado] ?? 7;
}

@Component({
    selector: 'app-dashboard',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [RouterLink, TranslatePipe, ContratosExpedienteComponent, FotosExpedienteComponent, VideoFichaComponent, ResumenExpedienteComponent],
    templateUrl: './dashboard.component.html',
    styleUrl: './dashboard.component.css'
})
export class DashboardComponent implements OnInit {
  private matterportIframe = viewChild<ElementRef<HTMLIFrameElement>>('matterportIframe');
  private mediaVideo       = viewChild<ElementRef<HTMLVideoElement>>('mediaVideo');

  private auth               = inject(AuthSupabaseService);
  private expedienteService  = inject(ExpedienteService);
  private archivoService     = inject(ArchivoService);
  private documentosService  = inject(DocumentosClienteService);
  private contratoService    = inject(ContratoService);
  private translate          = inject(TranslateService);
  private sanitizer          = inject(DomSanitizer);

  user        = toSignal(this.auth.user$);
  currentLang = toSignal(
    this.translate.onLangChange.pipe(map(e => e.lang)),
    { initialValue: this.translate.currentLang || 'fr' },
  );

  perfil          = signal<{ nombre: string | null; apellido: string | null } | null>(null);
  expedientes     = signal<ExpedienteCliente[]>([]);
  cargando        = signal(true);
  idSeleccionado  = signal<string | null>(null);
  detalleActivo   = signal<ExpedienteVistaCliente | null>(null);
  cargandoDetalle = signal(false);
  matterportTip   = signal(false);

  // Media zone — index: 0..tourUrls.length-1 = tours, then videos
  tourUrls    = signal<string[]>([]);
  videos      = signal<ArchivoRow[]>([]);
  mediaActiva = signal<number>(0);

  // Historia del expediente activo (los contratos salen de `contratos`)
  ofertasHistorial  = signal<OfertaHistorialItem[]>([]);

  fotosExp         = signal<ArchivoRow[]>([]);
  documentosExp    = signal<ArchivoRow[]>([]);
  // "Mis documentos": documentos del expediente de TODAS las fuentes (expediente,
  // estimación, oferta, contrato, obra) y roles — paridad con my-documents/list.
  documentosVM     = signal<ArchivoVM[]>([]);
  // …y, arriba, los videos de presentación del estimador y de los
  // constructores del expediente (sólo para ver).
  presentacionesVM = signal<ArchivoVM[]>([]);
  totalDocumentos  = computed(() => this.documentosVM().length + this.presentacionesVM().length);
  // `documentosVM` ya llegó para el expediente activo (los contratos enseñan
  // los del constructor; hasta entonces dicen "cargando", no "vacío").
  documentosCargados = signal(false);
  // Fotos e imágenes que adjuntó el cliente al expediente: las de tipo 'foto'
  // y los documentos que son imagen (p. ej. subidos con el botón de documento).
  fotosCliente     = signal<ArchivoVM[]>([]);
  /** El cliente agrega y borra sus fotos salvo en un expediente archivado (como en la ficha). */
  fotosEditables = computed(() => {
    const exp = this.expedienteActivo();
    return !!exp && exp.estado !== 'archivado';
  });
  /** Expediente con una subida de fotos en curso; null sin ninguna. */
  private subiendoFotosEn = signal<string | null>(null);
  subiendoFotos = computed(() =>
    this.subiendoFotosEn() !== null && this.subiendoFotosEn() === this.idSeleccionado());
  avisoFotos = signal<AvisoFotos | null>(null);
  // Contratos del expediente (uno por constructor adjudicado), con el avance
  // de la obra de cada uno (seguimiento_obra).
  contratos        = signal<ContratoPanelCliente[]>([]);
  eliminando       = signal<string | null>(null);

  readonly FASES = FASES;

  // ── KPI computed ──────────────────────────────────────────────────────────

  // Mismos criterios que los filtros de «Mis expedientes» (?filtro=…), que es
  // a donde lleva cada contador.

  /** Contratos de todos los expedientes (estado), para saber cuáles están finalizados. */
  private contratosTodos = signal<ContratoObraResumen[]>([]);

  private esFinalizado(e: ExpedienteCliente): boolean {
    return expedienteFinalizado(e.estado, this.contratosTodos().filter(c => c.expediente_id === e.id));
  }

  total       = computed(() => this.expedientes().length);
  /** En curso: todo lo que no está finalizado, incluida la obra sin terminar. */
  enProceso   = computed(() => this.expedientes().filter(e => !this.esFinalizado(e)).length);
  conOfertas  = computed(() =>
    this.expedientes().filter(e => e.estado === 'en_oferta').length);
  /** Finalizados: obra cerrada (todos los contratos completados), cancelados o archivados. */
  completados = computed(() => this.expedientes().filter(e => this.esFinalizado(e)).length);

  // ── Active expediente ─────────────────────────────────────────────────────

  expedienteActivo = computed(() =>
    this.expedientes().find(e => this.expId(e) === this.idSeleccionado())
    ?? this.expedientes()[0]
    ?? null
  );

  faseActual = computed((): number => {
    const exp = this.expedienteActivo();
    return exp ? (FASE_MAP[exp.estado] ?? 1) : 0;
  });

  estadoClase = computed((): string => {
    const exp = this.expedienteActivo();
    return exp ? (ESTADO_CLASE[exp.estado] ?? 'estado-badge--nuevo') : 'estado-badge--nuevo';
  });

  /** Avance hasta el contrato: 100 % solo con el contrato firmado. */
  faseActualPct = computed((): number => {
    const exp = this.expedienteActivo();
    return exp ? avanceContratacion(exp.estado) : 0;
  });

  /** Contrato del expediente activo pendiente de firma (enlace directo «Firmar»). */
  contratoPorFirmar = computed(() => this.contratos().find(c => c.estado === 'generado') ?? null);

  matterportUrl = computed((): SafeResourceUrl | null => {
    if (!this.activaEsTour()) return null;
    const url = this.tourUrls()[this.mediaActiva()];
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  });

  // ── Media zone computed ───────────────────────────────────────────────────

  activaEsTour = computed(() => this.mediaActiva() < this.tourUrls().length);
  tieneTour    = computed(() => this.tourUrls().length > 0);
  tieneVideos  = computed(() => this.videos().length > 0);
  tieneMedia   = computed(() => this.tieneTour() || this.tieneVideos());

  tieneEstimacion = computed(() => !!this.detalleActivo()?.estimador_nombre);
  tieneContrato   = computed(() => this.contratos().length > 0);

  // ── Avance computed ───────────────────────────────────────────────────────

  expCancelado = computed(() => this.expedienteActivo()?.estado === 'cancelado');

  /** Los cancelados no cuentan ni en el avance ni en el costo. */
  contratosVigentes = computed(() => this.contratos().filter(c => c.estado !== 'cancelado'));

  /**
   * Avance de todos los contratos: media del avance de obra de los vigentes,
   * todos con el mismo peso — la misma regla que la base aplica a los
   * servicios de un contrato (`recalcular_avance_seguimiento`).
   */
  avanceContratos = computed((): number => {
    const vs = this.contratosVigentes();
    return vs.length ? Math.round(vs.reduce((s, c) => s + c.avance_obra, 0) / vs.length) : 0;
  });

  /** Fechas clave: los contratos en el orden en que se adjudicaron. */
  contratosCronologicos = computed(() =>
    [...this.contratos()].sort((a, b) =>
      new Date(a.generado_en).getTime() - new Date(b.generado_en).getTime()));

  obrasCompletadas = computed(() =>
    this.contratosVigentes().filter(c => c.obra_estado === 'completada').length);

  videoActivoUrl = computed((): string | null => {
    if (this.activaEsTour()) return null;
    const vidIdx = this.mediaActiva() - this.tourUrls().length;
    const v = this.videos()[vidIdx];
    return v ? this.archivoService.publicUrl(v.url_storage) : null;
  });

  // ── Timeline computed ─────────────────────────────────────────────────────

  timelineEventos = computed((): TimelineEvento[] => {
    const d = this.detalleActivo();
    if (!d) return [];

    const events: TimelineEvento[] = [];

    // ── 1. Expediente creado ──────────────────────────────────────────────
    events.push({ fecha: d.creado_en, tipo: 'creacion', icon: 'bi-folder-plus', titulo: 'timeline.created' });

    // ── 2. Estimador asignado ─────────────────────────────────────────────
    if (d.estimador_nombre) {
      events.push({
        fecha: d.fecha_visita, tipo: 'asignacion', icon: 'bi-person-check',
        titulo: 'timeline.estimator_assigned', subtitulo: d.estimador_nombre,
      });
    }

    // ── 3. Visita / estimación realizada ──────────────────────────────────
    if (d.fecha_visita_real) {
      events.push({
        fecha: d.fecha_visita_real, tipo: 'visita_real',
        icon: 'bi-calendar-check', titulo: 'timeline.visit_done',
      });
    } else if (d.fecha_visita && d.estimador_nombre) {
      events.push({
        fecha: d.fecha_visita, tipo: 'visita_prog',
        icon: 'bi-calendar-check', titulo: 'timeline.visit_scheduled',
      });
    }

    // ── 4. Tour / videos disponibles ─────────────────────────────────────
    if (this.tourUrls().length > 0 || this.videos().length > 0) {
      events.push({
        fecha: d.fecha_visita_real ?? d.fecha_visita, tipo: 'tour',
        icon: 'bi-camera-video', titulo: 'timeline.tour_available',
      });
    }

    // ── 5. Ofertas recibidas (una por oferta) ─────────────────────────────
    const ofertas = this.ofertasHistorial();
    for (let i = 0; i < ofertas.length; i++) {
      events.push({
        fecha: ofertas[i].creado_en,
        tipo:  `oferta_${i}`,
        icon:  'bi-chat-square-quote',
        titulo: 'timeline.offer_received',
        subtitulo: `#${i + 1}`,
      });
    }

    // ── 6. Contratos: uno por constructor adjudicado, cada uno con su
    //       aceptación → firma → inicio → ejecución → fin. El nombre del
    //       constructor distingue los eventos y el id los hace únicos (track).
    for (const c of this.contratos()) {
      const quien = c.constructor_nombre;
      events.push({
        fecha: c.generado_en, tipo: `oferta_aceptada_${c.id}`,
        icon: 'bi-handshake', titulo: 'timeline.offer_accepted', subtitulo: quien,
      });

      if (c.firmado_en) {
        events.push({
          fecha: c.firmado_en, tipo: `contrato_firmado_${c.id}`,
          icon: 'bi-pen', titulo: 'timeline.contract_signed', subtitulo: quien,
        });
      }

      // Tres fechas distintas: la propuesta (oferta) solo se enseña mientras
      // la obra no ha empezado; el inicio real lo fija el primer reporte.
      if (c.obra_inicio_real) {
        events.push({
          fecha: c.obra_inicio_real, tipo: `inicio_obras_${c.id}`,
          icon: 'bi-hammer', titulo: 'timeline.works_started', subtitulo: quien,
        });
      } else if (c.obra_inicio_confirmado) {
        events.push({
          fecha: c.obra_inicio_confirmado, tipo: `inicio_confirmado_${c.id}`,
          icon: 'bi-calendar-check', titulo: 'timeline.start_confirmed', subtitulo: quien,
        });
      } else if (c.fecha_inicio) {
        events.push({
          fecha: c.fecha_inicio, tipo: `inicio_propuesto_${c.id}`,
          icon: 'bi-calendar-event', titulo: 'timeline.start_proposed', subtitulo: quien,
        });
      }

      const fin = CONTRATO_EVENTO_FIN[c.estado];
      if (fin) {
        events.push({
          fecha: c.actualizado_en, tipo: `${fin.tipo}_${c.id}`,
          icon: fin.icon, titulo: fin.titulo, subtitulo: quien,
        });
      }
    }

    return events.sort((a, b) =>
      new Date(b.fecha ?? '').getTime() - new Date(a.fecha ?? '').getTime()
    );
  });

  // ── Calendar ─────────────────────────────────────────────────────────────

  calAnchor    = signal<Date>(new Date());
  calExpandido = signal(false);
  calMes       = signal<{ year: number; month: number }>({
    year: new Date().getFullYear(),
    month: new Date().getMonth(),
  });

  calMesLabel = computed((): string => {
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.currentLang()] ?? 'fr-CA';
    const ref = this.calExpandido()
      ? new Date(this.calMes().year, this.calMes().month, 1)
      : new Date(this.calAnchor().getFullYear(), this.calAnchor().getMonth(), 1);
    return new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }).format(ref);
  });

  calWeekdays = computed((): string[] => {
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.currentLang()] ?? 'fr-CA';
    return Array.from({ length: 7 }, (_, i) =>
      new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(2025, 0, 6 + i))
    );
  });

  calDias = computed((): { day: number; inMonth: boolean; isToday: boolean; isAnchor: boolean; eventos: TimelineEvento[] }[] => {
    const anchor  = this.calAnchor();
    const today   = new Date();
    const eventos = this.timelineEventos();

    if (!this.calExpandido()) {
      // Week view: 7 days of the week containing the anchor (Monday-first)
      const dow       = anchor.getDay();
      const mondayOff = (dow + 6) % 7;
      const monday    = new Date(anchor);
      monday.setDate(anchor.getDate() - mondayOff);

      return Array.from({ length: 7 }, (_, i) => {
        const d        = new Date(monday);
        d.setDate(monday.getDate() + i);
        const isToday  = d.toDateString() === today.toDateString();
        const isAnchor = d.toDateString() === anchor.toDateString();
        const dayEvts  = eventos.filter(e => {
          if (!e.fecha) return false;
          const ev = new Date(e.fecha.includes('T') ? e.fecha : `${e.fecha}T00:00:00`);
          return ev.toDateString() === d.toDateString();
        });
        return { day: d.getDate(), inMonth: d.getMonth() === anchor.getMonth(), isToday, isAnchor, eventos: dayEvts };
      });
    }

    // Month view
    const { year, month } = this.calMes();
    const firstWeekday    = new Date(year, month, 1).getDay();
    const offset          = (firstWeekday + 6) % 7;
    const daysInMonth     = new Date(year, month + 1, 0).getDate();
    const daysInPrev      = new Date(year, month, 0).getDate();
    const days: { day: number; inMonth: boolean; isToday: boolean; isAnchor: boolean; eventos: TimelineEvento[] }[] = [];

    for (let i = offset - 1; i >= 0; i--) {
      days.push({ day: daysInPrev - i, inMonth: false, isToday: false, isAnchor: false, eventos: [] });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      const date     = new Date(year, month, d);
      const isToday  = date.toDateString() === today.toDateString();
      const isAnchor = date.toDateString() === anchor.toDateString();
      const dayEvts  = eventos.filter(e => {
        if (!e.fecha) return false;
        const ev = new Date(e.fecha.includes('T') ? e.fecha : `${e.fecha}T00:00:00`);
        return ev.getFullYear() === year && ev.getMonth() === month && ev.getDate() === d;
      });
      days.push({ day: d, inMonth: true, isToday, isAnchor, eventos: dayEvts });
    }
    const tail = (7 - (days.length % 7)) % 7;
    for (let d = 1; d <= tail; d++) {
      days.push({ day: d, inMonth: false, isToday: false, isAnchor: false, eventos: [] });
    }
    return days;
  });

  calPrev(): void {
    if (!this.calExpandido()) {
      const d = new Date(this.calAnchor());
      d.setDate(d.getDate() - 7);
      this.calAnchor.set(d);
    } else {
      const { year, month } = this.calMes();
      this.calMes.set(month === 0 ? { year: year - 1, month: 11 } : { year, month: month - 1 });
    }
  }

  calNext(): void {
    if (!this.calExpandido()) {
      const d = new Date(this.calAnchor());
      d.setDate(d.getDate() + 7);
      this.calAnchor.set(d);
    } else {
      const { year, month } = this.calMes();
      this.calMes.set(month === 11 ? { year: year + 1, month: 0 } : { year, month: month + 1 });
    }
  }

  calPrevYear(): void {
    const { year, month } = this.calMes();
    this.calMes.set({ year: year - 1, month });
  }

  calNextYear(): void {
    const { year, month } = this.calMes();
    this.calMes.set({ year: year + 1, month });
  }

  calToggleExpand(): void {
    if (!this.calExpandido()) {
      const a = this.calAnchor();
      this.calMes.set({ year: a.getFullYear(), month: a.getMonth() });
      this.calExpandido.set(true);
    } else {
      this.calExpandido.set(false);
    }
  }

  private calInicializar(): void {
    const eventos = this.timelineEventos();
    if (eventos.length === 0) return;
    const now     = new Date();
    const futuros = eventos
      .filter(e => e.fecha && new Date(e.fecha.includes('T') ? e.fecha : `${e.fecha}T00:00:00`) >= now)
      .sort((a, b) => new Date(a.fecha!).getTime() - new Date(b.fecha!).getTime());
    const target = futuros.length > 0 ? futuros[0] : eventos[0];
    if (target.fecha) {
      const d = new Date(target.fecha.includes('T') ? target.fecha : `${target.fecha}T00:00:00`);
      this.calAnchor.set(d);
      this.calMes.set({ year: d.getFullYear(), month: d.getMonth() });
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  get bienvenida(): string {
    const p = this.perfil();
    if (p?.nombre) {
      return [p.nombre, p.apellido].filter(Boolean).join(' ');
    }
    const u = this.user();
    return u?.user_metadata?.['full_name'] ?? u?.email?.split('@')[0] ?? '';
  }

  expId(exp: ExpedienteCliente): string { return exp.id; }

  /** Avance hasta el contrato (no de obra) de una tarjeta de la lista. */
  progresoPct(exp: ExpedienteCliente): number {
    return avanceContratacion(exp.estado);
  }

  estadoClaseFor(estado: string): string {
    return ESTADO_CLASE[estado] ?? 'estado-badge--nuevo';
  }

  servicioNombre(s: ExpedienteCliente['servicio']): string {
    if (!s) return '';
    const lang = this.currentLang();
    if (lang === 'en') return s.nombre_en || s.nombre_fr || s.nombre_es || '';
    if (lang === 'es') return s.nombre_es || s.nombre_fr || '';
    return s.nombre_fr || s.nombre_es || '';
  }

  servicioNombreVista(d: ExpedienteVistaCliente): string {
    const lang = this.currentLang();
    if (lang === 'en') return d.servicio_nombre_en || d.servicio_nombre;
    if (lang === 'fr') return d.servicio_nombre_fr || d.servicio_nombre;
    return d.servicio_nombre;
  }

  isFaseDone(idx: number): boolean   { return this.faseActual() > idx + 1; }
  isFaseActive(idx: number): boolean { return this.faseActual() === idx + 1; }

  /**
   * Fecha sola (AAAA-MM-DD): tal cual. Instante (timestamptz, como
   * generado_en o firmado_en): su día en Montreal, no en la zona del
   * navegador.
   */
  formatFecha(valor: string | null | undefined): string {
    if (!valor) return '—';
    const soloFecha = /^\d{4}-\d{2}-\d{2}$/.test(valor);
    const d = soloFecha ? new Date(`${valor}T00:00:00`) : new Date(valor);
    if (isNaN(d.getTime())) return '—';
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.translate.currentLang] ?? 'fr-CA';
    const parts  = new Intl.DateTimeFormat(locale, {
      day: 'numeric', month: 'long', year: 'numeric',
      ...(soloFecha ? {} : { timeZone: 'America/Toronto' }),
    }).formatToParts(d);
    const p: Record<string, string> = {};
    for (const part of parts) p[part.type] = part.value;
    return this.translate.currentLang === 'en'
      ? `${p['month']} ${p['day']}, ${p['year']}`
      : `${p['day']} ${p['month']} ${p['year']}`;
  }

  seleccionarMedia(idx: number) {
    this.mediaActiva.set(idx);
  }

  formatPrecio(precio: number): string {
    return new Intl.NumberFormat('fr-CA', {
      style: 'currency', currency: 'CAD', maximumFractionDigits: 0,
    }).format(precio);
  }

  mimeIcon(mime: string): string {
    if (mime.startsWith('image/')) return 'bi-image';
    if (mime.includes('pdf'))      return 'bi-file-earmark-pdf';
    return 'bi-file-earmark';
  }

  docUrl(archivo: ArchivoRow): string {
    return this.archivoService.publicUrl(archivo.url_storage);
  }

  solicitarFullscreen() {
    if (this.activaEsTour()) {
      const el = this.matterportIframe()?.nativeElement as HTMLIFrameElement & { requestFullscreen?: () => void };
      if (el?.requestFullscreen) el.requestFullscreen();
    } else {
      const el = this.mediaVideo()?.nativeElement;
      if (el?.requestFullscreen) el.requestFullscreen();
    }
  }

  dismissMatterportTip() {
    this.matterportTip.set(false);
    localStorage.setItem('matterport_tip_shown', '1');
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async ngOnInit() {
    const userId = this.user()?.id;
    if (!userId) return;
    try {
      const { data: perfilData } = await this.auth.client
        .from('perfil')
        .select('nombre, apellido')
        .eq('id', userId)
        .single();
      if (perfilData) this.perfil.set(perfilData);

      const exps = await this.expedienteService.getMisExpedientes(userId);
      exps.sort((a, b) => estadoPriority(a) - estadoPriority(b)
        || new Date(b.creado_en).getTime() - new Date(a.creado_en).getTime());
      this.expedientes.set(exps);
      // Sin esto los contadores tratan todo `contratado` como en curso: es lo seguro.
      this.contratoService.getResumenObraExpedientes(exps.map(e => e.id))
        .then(cs => this.contratosTodos.set(cs))
        .catch(e => console.error('[Dashboard contratos]', e?.message));

      if (exps.length > 0) {
        this.idSeleccionado.set(this.expId(exps[0]));
        await this.cargarDetalle(this.expId(exps[0]));
        if (!localStorage.getItem('matterport_tip_shown')) {
          this.matterportTip.set(true);
        }
      }
    } catch (e: any) {
      console.error('[Dashboard]', e.message);
    } finally {
      this.cargando.set(false);
    }
  }

  async seleccionarExpediente(id: string) {
    if (id === this.idSeleccionado()) return;
    this.idSeleccionado.set(id);
    this.detalleActivo.set(null);
    this.tourUrls.set([]);
    this.videos.set([]);
    this.fotosExp.set([]);
    this.documentosExp.set([]);
    this.documentosVM.set([]);
    this.presentacionesVM.set([]);
    this.documentosCargados.set(false);
    this.fotosCliente.set([]);
    this.avisoFotos.set(null);
    this.contratos.set([]);
    this.eliminando.set(null);
    this.ofertasHistorial.set([]);
    this.calExpandido.set(false);
    await this.cargarDetalle(id);
  }

  async eliminarArchivo(archivo: ArchivoRow): Promise<void> {
    this.eliminando.set(archivo.id);
    try {
      await this.archivoService.eliminar(archivo);
      const id = this.idSeleccionado() ?? this.expedienteActivo()?.id;
      if (!id) return;
      const archivos = await this.archivoService.cargarTodos(id);
      this.videos.set(archivos.videos);
      this.fotosExp.set(archivos.fotos);
      this.documentosExp.set(archivos.documentos);
    } catch (e: any) {
      console.error('[Dashboard delete]', e.message);
    } finally {
      this.eliminando.set(null);
    }
  }

  /**
   * Carga en "Mis documentos" los documentos del expediente de todas las fuentes
   * (expediente, estimación, oferta, contrato, obra) y roles, vía el mismo
   * servicio que usa client/my-documents/list: los de tipo 'documento' y los
   * videos de presentación. Si entretanto se eligió otro expediente, descarta.
   */
  private async cargarDocumentosVM(id: string): Promise<void> {
    const clienteId = this.user()?.id ?? '';
    const numero = this.expedientes().find(e => this.expId(e) === id)?.numero ?? '';
    try {
      const archivos = await this.documentosService.getArchivosDeExpediente(id, numero, clienteId, { presentaciones: true });
      if (this.idSeleccionado() !== id) return;
      this.documentosVM.set(archivos.filter(a => a.tipo === 'documento'));
      this.presentacionesVM.set(archivos.filter(a => a.fuente === 'presentacion'));
      this.fotosCliente.set(archivos.filter(a =>
        a.fuente === 'expediente'
        && (a.subidoPorRol === 'cliente' || a.subidoPor === clienteId)
        && (a.tipo === 'foto' || a.mimeType.startsWith('image/'))));
    } catch {
      if (this.idSeleccionado() !== id) return;
      this.documentosVM.set([]);
      this.presentacionesVM.set([]);
      this.fotosCliente.set([]);
    }
    this.documentosCargados.set(true);
  }

  /** Borra un documento propio del expediente y recarga la lista. */
  async eliminarDocumento(doc: ArchivoVM): Promise<void> {
    await this.borrarArchivoVM(doc);
  }

  /**
   * "Mis fotos del expediente": sube las fotos válidas (mismo límite que el
   * resto de la app: JPG/PNG/WebP/GIF/HEIC, 5 MB) y avisa de las que no. Las
   * que sí subieron aparecen aunque otra falle.
   */
  async subirFotos(files: File[]): Promise<void> {
    const id  = this.idSeleccionado();
    const uid = this.user()?.id;
    if (!id || !uid || !this.fotosEditables() || this.subiendoFotosEn() !== null) return;

    const validas = files.filter(f => !validateFile(f, FILE_LIMITS.FOTO.maxBytes, FILE_LIMITS.FOTO.types));
    const rechazadas = files.length - validas.length;
    this.avisoFotos.set(rechazadas === 0 ? null : {
      key: rechazadas === 1 ? 'dashboard_client.fotos_rechazadas_one' : 'dashboard_client.fotos_rechazadas',
      n:   rechazadas,
    });
    if (!validas.length) return;

    this.subiendoFotosEn.set(id);
    try {
      for (const f of validas) await this.archivoService.subir(id, 'foto', f, uid);
    } catch (e: any) {
      console.error('[Dashboard upload photo]', e?.message);
      if (this.idSeleccionado() === id) this.avisoFotos.set({ key: 'dashboard_client.fotos_error_subir' });
    } finally {
      await this.cargarDocumentosVM(id);     // descarta si entretanto se cambió de expediente
      this.subiendoFotosEn.set(null);
    }
  }

  /** "Mis fotos del expediente": borra una foto propia. */
  async eliminarFoto(foto: ArchivoVM): Promise<void> {
    if (!this.fotosEditables()) return;
    const id = this.idSeleccionado();
    this.avisoFotos.set(null);
    const resultado = await this.borrarArchivoVM(foto);
    if (resultado === 'error' && this.idSeleccionado() === id) {
      this.avisoFotos.set({ key: 'dashboard_client.fotos_error_eliminar' });
    }
  }

  /** Borra un archivo propio del expediente y recarga documentos y fotos. */
  private async borrarArchivoVM(doc: ArchivoVM): Promise<'ok' | 'omitido' | 'error'> {
    if (!doc.esPropio || !doc.archivoId || this.eliminando() !== null) return 'omitido';
    this.eliminando.set(doc.id);
    try {
      await this.archivoService.eliminar({
        id:             doc.archivoId,
        nombre_archivo: doc.nombre,
        url_storage:    doc.urlStorage,
        mime_type:      doc.mimeType,
        tamano_bytes:   doc.tamanoBytes,
        subido_por:     doc.subidoPor ?? undefined,
      });
      const id = this.idSeleccionado() ?? this.expedienteActivo()?.id;
      if (id) await this.cargarDocumentosVM(id);
      return 'ok';
    } catch (e: any) {
      console.error('[Dashboard delete]', e.message);
      return 'error';
    } finally {
      this.eliminando.set(null);
    }
  }

  private async cargarDetalle(id: string) {
    this.cargandoDetalle.set(true);
    this.mediaActiva.set(0);

    const [detalleResult, vidsResult, contratoResult] = await Promise.allSettled([
      this.expedienteService.getVistaParaCliente(id),
      this.archivoService.cargarTodos(id),
      this.contratoService.getPanelClienteExpediente(id),
    ]);

    if (detalleResult.status === 'fulfilled') {
      this.detalleActivo.set(detalleResult.value);
      this.tourUrls.set(EstimacionService.parseUrls(detalleResult.value.url_tour));
    } else {
      console.error('[Dashboard detalle]', (detalleResult.reason as any)?.message);
    }
    if (vidsResult.status === 'fulfilled') {
      this.videos.set(vidsResult.value.videos);
      this.fotosExp.set(vidsResult.value.fotos);
      this.documentosExp.set(vidsResult.value.documentos);
    } else {
      console.error('[Dashboard videos]', (vidsResult.reason as any)?.message);
      this.videos.set([]);
      this.fotosExp.set([]);
      this.documentosExp.set([]);
    }

    if (contratoResult.status === 'fulfilled') {
      this.contratos.set(contratoResult.value);
    } else {
      console.error('[Dashboard contratos]', (contratoResult.reason as any)?.message);
      this.contratos.set([]);
    }

    // Historial: ofertas del expediente (los contratos ya están en `contratos`)
    try {
      this.ofertasHistorial.set(await this.expedienteService.getOfertasHistorial(id));
    } catch {
      this.ofertasHistorial.set([]);
    }

    // "Mis documentos": carga los documentos del expediente de todas las fuentes
    // (expediente, estimación, oferta, contrato, obra) — igual que my-documents.
    await this.cargarDocumentosVM(id);

    this.calInicializar();
    this.cargandoDetalle.set(false);
  }
}
