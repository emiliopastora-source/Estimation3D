import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Router, RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../services/auth-supabase.service';
import { PaginationComponent } from '../../shared/pagination/pagination.component';
import { ExpedienteService } from '../../services/expediente.service';
import { ArchivoRepository } from '../../data/archivo.repository';
import { PerfilNombre, PerfilRepository } from '../../data/perfil.repository';
import { AdminDashboardService, TimelineEvent } from './admin-dashboard.service';
import {
  CasoCartera, Cartera, DIAS_ESTIMACION, DIAS_PARADO, Etapa, HORAS_OFERTA, Motivo, Situacion,
} from './cartera';
import { CarteraGraficosComponent } from './graficos/graficos.component';
import { nombreServicio } from '../../models';
import { FASES_OBRA } from '../../shared/util/avance-expediente';

const LOCALES: Record<string, string> = { es: 'es-CA', en: 'en-CA', fr: 'fr-CA' };

/** Lista donde están los expedientes de cada etapa. */
const RUTA_ETAPA: Record<Etapa, { ruta: string; query?: Record<string, string> }> = {
  por_estimar:       { ruta: '/admin/to-estimate' },
  esperando_ofertas: { ruta: '/admin/to-estimate', query: { estado: 'estimado' } },
  oferta_por_elegir: { ruta: '/admin/offer',       query: { estado: 'en_oferta' } },
  por_firmar:        { ruta: '/admin/contract' },
  en_obra:           { ruta: '/admin/construction-monitoring/list' },
};

@Component({
    selector: 'app-admin-dashboard',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [TranslatePipe, PaginationComponent, RouterLink, CarteraGraficosComponent],
    templateUrl: './dashboard.component.html',
    styleUrl: './dashboard.component.css'
})
export class AdminDashboardComponent implements OnInit {
  private svc       = inject(AdminDashboardService);
  private expSvc    = inject(ExpedienteService);
  private perfiles  = inject(PerfilRepository);
  private archivos  = inject(ArchivoRepository);
  private auth      = inject(AuthSupabaseService);
  private translate = inject(TranslateService);
  private router    = inject(Router);

  user   = toSignal(this.auth.user$);
  perfil = signal<{ nombre: string | null; apellido: string | null } | null>(null);

  cartera          = signal<Cartera | null>(null);
  timeline         = signal<TimelineEvent[]>([]);
  cargando         = signal(true);
  cargandoTimeline = signal(true);
  error            = signal<string | null>(null);
  refreshedAt      = signal('');
  filtroTimeline   = signal('todos');
  vistaTimeline    = signal<'tabla' | 'tarjetas'>('tabla');   // por defecto: tabla
  paginaTl         = signal(1);
  readonly TL_POR_PAGINA = 10;

  readonly timelineFiltros = [
    { key: 'todos',      labelKey: 'common.all' },
    { key: 'expediente', labelKey: 'admin_dashboard.tl_filter_exp' },
    { key: 'estimacion', labelKey: 'admin_dashboard.tl_filter_est' },
    { key: 'oferta',     labelKey: 'admin_dashboard.tl_filter_ofe' },
    { key: 'contrato',   labelKey: 'admin_dashboard.tl_filter_ctr' },
    { key: 'obra',       labelKey: 'admin_dashboard.tl_filter_obra' },
  ];

  timelineFiltrada = computed(() => {
    const f = this.filtroTimeline();
    const all = this.timeline();
    return f === 'todos' ? all : all.filter(e => e.tipo === f);
  });

  timelinePaginada = computed(() => {
    const items = this.timelineFiltrada();
    const page  = this.paginaTl();
    const start = (page - 1) * this.TL_POR_PAGINA;
    return items.slice(start, start + this.TL_POR_PAGINA);
  });

  setFiltroTimeline(key: string): void {
    this.filtroTimeline.set(key);
    this.paginaTl.set(1);
  }

  // ── Volumen vivo ──────────────────────────────────────────────────────────

  readonly rutaEtapa = RUTA_ETAPA;

  /** Tramos de la barra: cada etapa con su parte del volumen. */
  tramos = computed(() => {
    const c = this.cartera();
    return c?.valor ? c.etapas.filter(e => e.valor > 0).map(e => ({ etapa: e.etapa, pct: (e.valor / c.valor) * 100 })) : [];
  });

  /** Obras firmadas por fase, solo las fases con alguna. */
  fasesObra = computed(() => {
    const porFase = this.cartera()?.obras.porFase ?? {};
    return FASES_OBRA.filter(f => porFase[f]).map(f => ({ fase: f, n: porFase[f]! }));
  });

  // ── Excepciones ───────────────────────────────────────────────────────────

  readonly CASOS_VISIBLES = 3;
  /** Para que los textos digan siempre los plazos que aplica la regla. */
  readonly umbrales = { horas: HORAS_OFERTA, diasEst: DIAS_ESTIMACION, diasParado: DIAS_PARADO };
  private abiertas = signal<ReadonlySet<Situacion | 'normal'>>(new Set());

  abierta(s: Situacion | 'normal'): boolean { return this.abiertas().has(s); }

  alternar(s: Situacion | 'normal'): void {
    this.abiertas.update(v => {
      const n = new Set(v);
      if (!n.delete(s)) n.add(s);
      return n;
    });
  }

  casosVisibles(g: { situacion: Situacion; casos: CasoCartera[] }): CasoCartera[] {
    return this.abierta(g.situacion) ? g.casos : g.casos.slice(0, this.CASOS_VISIBLES);
  }

  /** Del gráfico a sus casos: los abre y deja el foco en el título del grupo. */
  irASituacion(s: Situacion | 'normal'): void {
    if (!this.abierta(s)) this.alternar(s);
    const titulo = document.getElementById(`grupo-${s}`);
    titulo?.focus({ preventScroll: true });
    titulo?.scrollIntoView({ block: 'start' });
  }

  /** Datos del motivo listos para su traducción. */
  paramsMotivo(m: Motivo): Record<string, string | number> {
    return {
      constructor: m.constructor_nombre ?? '—',
      fecha:       m.fecha ? this.formatDia(m.fecha) : '',
      dias:        m.dias ?? 0,
      n:           m.n ?? 0,
      accion:      m.accion ? this.translate.instant(`resumen.accion.${m.accion}`) : '',
    };
  }

  claveMotivo(m: Motivo): string {
    return `admin_dashboard.motivo_${m.codigo}${m.codigo === 'ofertas' && m.n === 1 ? '_una' : ''}`;
  }

  /** Enlace para contactar al cliente: correo y, si no tiene, teléfono. */
  contacto(c: CasoCartera): string | null {
    if (c.cliente.email) return `mailto:${c.cliente.email}?subject=${encodeURIComponent(c.numero)}`;
    return this.telefono(c);
  }

  telefono(c: CasoCartera): string | null {
    return c.cliente.telefono ? `tel:${c.cliente.telefono.replace(/[^\d+]/g, '')}` : null;
  }

  // ── Verificar el contrato del constructor ─────────────────────────────────

  revisandoId     = signal<string | null>(null);
  guardandoVerif  = signal(false);
  errorVerif      = signal<string | null>(null);
  avisoVerificado = signal<{ archivoId: string; numero: string; constructor: string } | null>(null);

  /** Contratos del caso que se pueden marcar; licencia o PDF se resuelven en su ficha. */
  porVerificar(c: CasoCartera): Motivo[] { return c.motivos.filter(m => m.contrato); }

  urlContrato(m: Motivo): string { return this.archivos.getPublicUrl(m.contrato!.ruta); }

  alternarRevision(c: CasoCartera): void {
    this.errorVerif.set(null);
    this.avisoVerificado.set(null);
    this.revisandoId.update(id => (id === c.id ? null : c.id));
  }

  async verificar(c: CasoCartera, m: Motivo): Promise<void> {
    const archivoId = m.contrato!.archivo_id;
    const ultimo    = this.porVerificar(c).length === 1;
    const hecho = await this.guardarVerificacion(() => this.archivos.marcarVerificado(archivoId));
    if (!hecho) return;
    if (ultimo) this.revisandoId.set(null);
    this.avisoVerificado.set({ archivoId, numero: c.numero, constructor: m.constructor_nombre ?? '—' });
  }

  async deshacerVerificacion(archivoId: string): Promise<void> {
    if (await this.guardarVerificacion(() => this.archivos.quitarVerificacion(archivoId))) this.avisoVerificado.set(null);
  }

  private async guardarVerificacion(accion: () => Promise<void>): Promise<boolean> {
    if (this.guardandoVerif()) return false;
    this.guardandoVerif.set(true);
    this.errorVerif.set(null);
    try {
      await accion();
      await this.cargar();
      // La fila o el botón pulsado pueden haber desaparecido: el foco va al grupo.
      document.getElementById('grupo-documentacion')?.focus();
      return true;
    } catch (e: any) {
      this.errorVerif.set(e?.message ?? this.translate.instant('admin_dashboard.err_load'));
      return false;
    } finally {
      this.guardandoVerif.set(false);
    }
  }

  // ── Reasignar estimador ───────────────────────────────────────────────────
  // Se hace aquí: admin/to-estimate/edit exige la fecha real de la visita para
  // guardar, y en una estimación retrasada esa visita puede no haberse hecho.

  reasignandoId   = signal<string | null>(null);
  estimadores     = signal<PerfilNombre[] | null>(null);
  nuevoEstimador  = signal('');
  guardandoEst    = signal(false);
  errorReasignar  = signal<string | null>(null);
  avisoReasignado = signal<{ numero: string; nombre: string } | null>(null);

  async abrirReasignar(c: CasoCartera): Promise<void> {
    this.errorReasignar.set(null);
    this.avisoReasignado.set(null);
    this.nuevoEstimador.set('');
    this.reasignandoId.set(c.id);
    if (this.estimadores()) return;
    try {
      this.estimadores.set(await this.perfiles.findActivosByRoles(['estimador']));
    } catch (e: any) {
      this.errorReasignar.set(e?.message ?? this.translate.instant('admin_dashboard.err_load'));
    }
  }

  cancelarReasignar(): void { this.cerrarReasignar(); }

  /** Cierra el formulario y devuelve el foco a su botón, que sigue en la fila. */
  private cerrarReasignar(): void {
    const id = this.reasignandoId();
    this.reasignandoId.set(null);
    if (id) document.getElementById(`reasignar-${id}`)?.focus();
  }

  async confirmarReasignar(c: CasoCartera): Promise<void> {
    const est = this.estimadores()?.find(e => e.id === this.nuevoEstimador());
    if (!est || this.guardandoEst()) return;
    this.guardandoEst.set(true);
    this.errorReasignar.set(null);
    try {
      // Solo llega aquí sin estimación publicada (nuevo o en estimación), así
      // que fijar `en_estimacion` no hace retroceder el expediente.
      await this.expSvc.asignarEstimador(c.id, est.id);
      this.cerrarReasignar();
      this.avisoReasignado.set({ numero: c.numero, nombre: `${est.nombre} ${est.apellido}`.trim() });
      await this.cargar();
    } catch (e: any) {
      this.errorReasignar.set(e?.message ?? this.translate.instant('admin_dashboard.err_load'));
    } finally {
      this.guardandoEst.set(false);
    }
  }

  get bienvenida(): string {
    const p = this.perfil();
    if (p?.nombre) {
      return [p.nombre, p.apellido].filter(Boolean).join(' ');
    }
    const u = this.user();
    return u?.user_metadata?.['full_name'] ?? u?.email?.split('@')[0] ?? '';
  }

  async ngOnInit() {
    const userId = this.user()?.id;
    if (userId) {
      const { data } = await this.auth.client
        .from('perfil')
        .select('nombre, apellido')
        .eq('id', userId)
        .single();
      if (data) this.perfil.set(data);
    }
    await this.cargar();
  }

  async recargar() {
    this.cargando.set(true);
    this.error.set(null);
    this.avisoReasignado.set(null);
    this.avisoVerificado.set(null);
    this.errorVerif.set(null);
    this.revisandoId.set(null);
    await this.cargar();
  }

  private async cargar() {
    try {
      const [cartera, tl] = await Promise.all([
        this.svc.getCartera(),
        this.svc.getTimeline(),
      ]);
      this.cartera.set(cartera);
      this.timeline.set(tl);
      this.refreshedAt.set(
        new Intl.DateTimeFormat('fr-CA', {
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        }).format(new Date())
      );
    } catch (e: any) {
      this.error.set(e?.message ?? this.translate.instant('admin_dashboard.err_load'));
    } finally {
      this.cargando.set(false);
      this.cargandoTimeline.set(false);
    }
  }

  /** Importe de un expediente o grupo: «—» si no se conoce. */
  formatPrecio(valor: number | null | undefined): string {
    return valor ? this.formatTotal(valor) : '—';
  }

  /** Total de la cartera: aquí cero es un dato. */
  formatTotal(valor: number): string {
    return new Intl.NumberFormat('fr-CA', {
      style: 'currency', currency: 'CAD', maximumFractionDigits: 0,
    }).format(valor);
  }

  /** Fecha sin hora (AAAA-MM-DD): se lee como día local, no como medianoche UTC. */
  formatDia(dia: string): string {
    return new Intl.DateTimeFormat(LOCALES[this.translate.currentLang] ?? 'fr-CA', {
      day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(`${dia}T12:00:00`));
  }

  formatTs(ts: string): string {
    if (!ts) return '—';
    const d = new Date(ts);
    if (isNaN(d.getTime())) return '—';
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.translate.currentLang] ?? 'fr-CA';
    return new Intl.DateTimeFormat(locale, {
      day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(d);
  }

  /** Servicio de un parte de obra, en el idioma activo. */
  servicioEvento(ev: TimelineEvent): string {
    return ev.servicio ? nombreServicio(ev.servicio, this.translate.currentLang ?? 'fr') : '';
  }

  tipoIcon(tipo: string): string {
    const m: Record<string, string> = {
      expediente: 'bi bi-folder2',
      estimacion: 'bi bi-clipboard-data',
      oferta:     'bi bi-box',
      contrato:   'bi bi-file-earmark-text',
      obra:       'bi bi-hammer',
    };
    return m[tipo] ?? 'bi bi-circle';
  }

  /** Ruta de edición por tipo de evento (la línea de actividad es clicable). */
  private readonly TL_RUTA: Record<TimelineEvent['tipo'], string> = {
    expediente: '/admin/file/edit',
    estimacion: '/admin/to-estimate/edit',
    oferta:     '/admin/offer/edit',
    contrato:   '/admin/contract/edit',
    obra:       '/admin/construction-monitoring/monitoring',
  };

  onTimelineClick(ev: TimelineEvent): void {
    if (!ev.entityId) return;
    const ruta = this.TL_RUTA[ev.tipo];
    if (ruta) this.router.navigate([ruta, ev.entityId]);
  }
}
