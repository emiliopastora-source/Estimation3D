import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ContratoService } from '../../../services/contrato.service';
import { ContratoConstructorListItem, nombreServicio } from '../../../models';
import { PaginationComponent } from '../../../shared/pagination/pagination.component';
import { FASES_OBRA, faseDesdeParam, faseObra } from '../../../shared/util/avance-expediente';
import {
  coincideBusqueda, direccionLinea1, direccionLinea2, direccionCompleta,
} from '../../../shared/util/busqueda';

@Component({
    selector: 'app-admin-construction-monitoring-list',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [TranslatePipe, PaginationComponent],
    templateUrl: './list.component.html',
    styleUrl: './list.component.css'
})
export class AdminConstructionMonitoringListComponent implements OnInit {
  private contratoService = inject(ContratoService);
  private translate       = inject(TranslateService);
  private router          = inject(Router);
  private route           = inject(ActivatedRoute);

  private _contratos = signal<ContratoConstructorListItem[]>([]);
  cargando  = signal(true);
  error     = signal<string | null>(null);

  busqueda     = signal('');
  filtroEstado = signal('todos');
  vista        = signal<'tabla' | 'tarjetas'>('tarjetas');   // por defecto: tarjetas

  // Filtro por fase de obra (contrato + seguimiento): el mismo criterio que los
  // contadores del dashboard, que enlazan aquí con ?estado=<fase>.
  readonly estados: string[] = ['todos', ...FASES_OBRA];
  readonly POR_PAGINA = 15;
  paginaActual = signal(1);

  contratosFiltrados = computed(() => {
    const q      = this.busqueda().trim();
    const estado = this.filtroEstado();

    return this._contratos().filter(c => {
      if (estado !== 'todos' && faseObra(c.estado, c.obra_estado) !== estado) return false;
      if (q) {
        const haystack = [
          c.expediente_numero,
          c.cliente_nombre,
          this.serviciosTexto(c),
          c.constructor_nombre,
          c.estado,
          // Dirección: en Canadá `direccion` lleva unidad + nº y calle,
          // `canton` la ciudad y `distrito` el código postal.
          c.direccion,
          c.canton,
          c.provincia,
          c.distrito,
        ].join(' ');
        if (!coincideBusqueda(haystack, q)) return false;
      }
      return true;
    });
  });

  hayFiltros = computed(() =>
    this.busqueda() !== '' || this.filtroEstado() !== 'todos'
  );

  // ── Dirección (formato postal en dos líneas) ─────────────────────────────
  direccionLinea1   = direccionLinea1;
  direccionLinea2   = direccionLinea2;
  direccionCompleta = direccionCompleta;

  contratosPaginados = computed(() => {
    const desde = (this.paginaActual() - 1) * this.POR_PAGINA;
    return this.contratosFiltrados().slice(desde, desde + this.POR_PAGINA);
  });

  estadoCounts = computed(() => {
    const counts: Record<string, number> = {};
    for (const c of this._contratos()) {
      const f = faseObra(c.estado, c.obra_estado);
      if (f) counts[f] = (counts[f] ?? 0) + 1;
    }
    return counts;
  });

  get total(): number { return this._contratos().length; }

  constructor() {
    effect(() => {
      this.busqueda();
      this.filtroEstado();
      this.paginaActual.set(1);
    }, { allowSignalWrites: true });
  }

  setBusqueda(e: Event) {
    this.busqueda.set((e.target as HTMLInputElement).value);
  }

  limpiarFiltros() {
    this.busqueda.set('');
    this.filtroEstado.set('todos');
  }

  async ngOnInit() {
    const fase = faseDesdeParam(this.route.snapshot.queryParamMap.get('estado'));
    if (fase) this.filtroEstado.set(fase);
    try {
      const data = await this.contratoService.getContratosMonitoringAdmin();
      // actualizado_en DESC, y a igualdad, firmado_en DESC.
      data.sort((a, b) => {
        const da = new Date(a.actualizado_en).getTime();
        const db = new Date(b.actualizado_en).getTime();
        if (da !== db) return db - da;
        const fa = a.firmado_en ? new Date(a.firmado_en).getTime() : 0;
        const fb = b.firmado_en ? new Date(b.firmado_en).getTime() : 0;
        return fb - fa;
      });
      this._contratos.set(data);
    } catch (e: any) {
      this.error.set(e.message);
    } finally {
      this.cargando.set(false);
    }
  }

  /**
   * Todos los servicios del contrato (los de su oferta) en el idioma activo.
   * Si no se pudieron leer, el principal del expediente, como antes.
   */
  serviciosTexto(c: ContratoConstructorListItem): string {
    const lang = this.translate.currentLang;
    if (c.servicios?.length) {
      return c.servicios.map(s => nombreServicio(s, lang)).join(' · ');
    }
    if (lang === 'en') return c.servicio_nombre_en || c.servicio_nombre;
    if (lang === 'fr') return c.servicio_nombre_fr || c.servicio_nombre;
    return c.servicio_nombre;
  }

  badgeContrato(estado: string): string {
    const map: Record<string, string> = {
      firmado:      'badge-firmado',
      en_ejecucion: 'badge-en-ejecucion',
      completado:   'badge-completado',
      cancelado:    'badge-cancelado',
      archivado:    'badge-archivado',
    };
    return map[estado] ?? '';
  }

  iconoFase(fase: string): string {
    const map: Record<string, string> = {
      no_iniciada: 'bi-hourglass', en_curso: 'bi-hammer', pausada: 'bi-pause-circle',
      por_cerrar: 'bi-flag', completada: 'bi-check-circle', cancelada: 'bi-x-circle',
    };
    return map[fase] ?? 'bi-circle';
  }

  iconoEstado(estado: string): string {
    const map: Record<string, string> = {
      firmado:      'bi-pen',
      en_ejecucion: 'bi-tools',
      completado:   'bi-check2-circle',
      cancelado:    'bi-x-circle',
      archivado:    'bi-archive',
    };
    return map[estado] ?? 'bi-circle';
  }

  formatFecha(valor: string | null): string {
    if (!valor) return '—';
    const raw = valor.includes('T') ? valor.split('T')[0] : valor;
    const d   = new Date(`${raw}T00:00:00`);
    if (isNaN(d.getTime())) return '—';
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.translate.currentLang] ?? 'fr-CA';
    return new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  }

  formatPrecio(precio: number | null): string {
    if (precio == null) return '—';
    return new Intl.NumberFormat('fr-CA', {
      style: 'currency', currency: 'CAD', maximumFractionDigits: 0,
    }).format(precio);
  }

  irAMonitoreo(id: string): void {
    this.router.navigate(['/admin/construction-monitoring/monitoring', id]);
  }

  plazoLabel(c: ContratoConstructorListItem): string {
    if (c.plazo_semanas_min == null && c.plazo_semanas_max == null) return '—';
    if (c.plazo_semanas_min === c.plazo_semanas_max) return `${c.plazo_semanas_min} sem`;
    return `${c.plazo_semanas_min ?? '?'}–${c.plazo_semanas_max ?? '?'} sem`;
  }
}
