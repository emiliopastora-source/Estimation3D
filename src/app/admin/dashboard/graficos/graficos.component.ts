import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { Params, RouterLink } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { map, startWith } from 'rxjs';
import { Cartera, Etapa, HORAS_OFERTA, MesCartera, Prioridad, Situacion } from '../cartera';
import { escala } from './escala';

const LOCALES: Record<string, string> = { es: 'es-CA', en: 'en-CA', fr: 'fr-CA' };

const CAD = new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 0 });
const CAD_CORTO = new Intl.NumberFormat('fr-CA', { style: 'currency', currency: 'CAD', notation: 'compact', maximumFractionDigits: 0 });

type Serie = Exclude<keyof MesCartera, 'mes'>;
const SERIES: readonly { campo: Serie; nombre: string }[] = [
  { campo: 'creados',  nombre: 'admin_dashboard.gra_creados' },
  { campo: 'ofertas',  nombre: 'admin_dashboard.gra_ofertas' },
  { campo: 'firmados', nombre: 'admin_dashboard.gra_firmados' },
  { campo: 'importe',  nombre: 'admin_dashboard.gra_importe_firmado' },
];

/** Cuántos meses caben rotulados bajo un panel sin pisarse. */
const ROTULOS = 4;

/**
 * La cartera del administrador en gráficos: cuánto hay en cada etapa, qué la
 * frena y cómo ha evolucionado. Solo dibuja; las cifras vienen de `Cartera`.
 */
@Component({
  selector: 'app-cartera-graficos',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslatePipe, RouterLink],
  templateUrl: './graficos.component.html',
  styleUrl: './graficos.component.css',
  host: { '(document:keydown.escape)': 'detalle.set(null)' },
})
export class CarteraGraficosComponent {
  private translate = inject(TranslateService);

  readonly cartera = input.required<Cartera>();
  /** Lista que abre cada etapa. */
  readonly rutas   = input.required<Record<Etapa, { ruta: string; query?: Params }>>();
  /** Situación cuyos casos se quieren ver en la lista. */
  readonly verCasos = output<Situacion | 'normal'>();

  readonly umbrales = { horas: HORAS_OFERTA };

  /** Fila con el detalle a la vista, por puntero o por foco. */
  readonly detalle = signal<string | null>(null);

  private idioma = toSignal(
    this.translate.onLangChange.pipe(map(e => e.lang), startWith(this.translate.currentLang)),
    { requireSync: true },
  );

  // ── Por etapa ─────────────────────────────────────────────────────────────

  readonly etapas = computed(() => {
    const c = this.cartera();
    const maxN     = Math.max(...c.etapas.map(e => e.expedientes), 1);
    const maxValor = Math.max(...c.etapas.map(e => e.valor), 1);
    return c.etapas.map(e => ({
      ...e,
      ...this.rutas()[e.etapa],
      largoN:     e.expedientes / maxN,
      largoValor: e.valor / maxValor,
      pctN:       porcentaje(e.expedientes, c.expedientes),
      pctValor:   porcentaje(e.valor, c.valor),
    }));
  });

  // ── Por situación ─────────────────────────────────────────────────────────

  readonly situaciones = computed(() => {
    const c = this.cartera();
    const filas: { situacion: Situacion | 'normal'; prioridad: Prioridad | 'normal'; n: number; valor: number }[] = [
      ...c.excepciones.map(g => ({ situacion: g.situacion, prioridad: g.prioridad, n: g.casos.length, valor: g.valor })),
      { situacion: 'normal', prioridad: 'normal', n: c.normales.length, valor: c.normales.reduce((s, x) => s + (x.valor ?? 0), 0) },
    ];
    const max = Math.max(...filas.map(f => f.n), 1);
    return filas.map(f => ({ ...f, largo: f.n / max }));
  });

  readonly prioridades: readonly (Prioridad | 'normal')[] = ['critica', 'alta', 'media', 'normal'];

  // ── Por mes ───────────────────────────────────────────────────────────────

  /** Mes señalado: el mismo en los cuatro paneles. Null, el total del periodo. */
  readonly mes = signal<number | null>(null);

  readonly meses = computed(() => {
    const locale = LOCALES[this.idioma()] ?? 'fr-CA';
    const corto  = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
    const largo  = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const datos  = this.cartera().mensual;
    const cada   = Math.ceil(datos.length / ROTULOS);
    return datos.map((m, i) => {
      const dia = new Date(`${m.mes}-01T00:00:00Z`);
      return {
        ...m,
        largo:    largo.format(dia),
        // Se cuenta desde el final para que el mes actual lleve siempre su nombre.
        corto:    corto.format(dia).replace('.', ''),
        rotulado: (datos.length - 1 - i) % cada === 0,
        en_curso: i === datos.length - 1,
      };
    });
  });

  readonly hayActividad = computed(() => this.cartera().mensual.some(m => SERIES.some(s => m[s.campo] > 0)));

  readonly paneles = computed(() => {
    const datos = this.cartera().mensual;
    // Los tres recuentos comparten escala: se comparan entre sí de un vistazo.
    const recuento = escala(Math.max(0, ...datos.flatMap(m => [m.creados, m.ofertas, m.firmados])), true);
    return SERIES.map(({ campo: serie, nombre }) => {
      const valores = datos.map(m => m[serie]);
      const marcas  = serie === 'importe' ? escala(Math.max(0, ...valores)) : recuento;
      const tope    = marcas[marcas.length - 1] || 1;
      return {
        serie, nombre, valores,
        total:  valores.reduce((s, v) => s + v, 0),
        altos:  valores.map(v => (v / tope) * 100),
        marcas: marcas.map(v => ({ alto: (v / tope) * 100, texto: serie === 'importe' && v ? CAD_CORTO.format(v) : String(v) })),
      };
    });
  });

  /** Izquierda y derecha recorren los meses; se entra por el más reciente. */
  moverMes(ev: Event, paso: number): void {
    ev.preventDefault();
    const ultimo = this.meses().length - 1;
    this.mes.update(i => Math.min(ultimo, Math.max(0, (i ?? ultimo) + paso)));
  }

  entrarMes(): void { this.mes.update(i => i ?? this.meses().length - 1); }

  formato(serie: Serie, v: number): string { return serie === 'importe' ? CAD.format(v) : String(v); }

  importe(v: number): string { return v ? CAD.format(v) : '—'; }
}

const porcentaje = (parte: number, total: number) => (total ? Math.round((parte / total) * 100) : 0);
