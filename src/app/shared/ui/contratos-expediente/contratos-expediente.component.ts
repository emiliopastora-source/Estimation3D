import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { ContratoPanelCliente, ServicioContrato } from '../../../models';
import { ArchivoVM } from '../../../services/documentos-cliente.service';

const LOCALES: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };

/**
 * Contratos del expediente en el panel del cliente: uno por constructor
 * adjudicado, cada uno con el avance de su obra, y el costo total al pie.
 *
 * Los cancelados se listan (al final y atenuados) pero no suman al total: el
 * cliente ya no los paga.
 */
/** Cancelados y archivados: se listan al final, atenuados, y no suman al total. */
function fueraDeObra(estado: string): boolean {
  return estado === 'cancelado' || estado === 'archivado';
}

@Component({
    selector: 'app-contratos-expediente',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [RouterLink, TranslatePipe],
    templateUrl: './contratos-expediente.component.html',
    styleUrl: './contratos-expediente.component.css'
})
export class ContratosExpedienteComponent {
  private translate = inject(TranslateService);

  /** Todos los contratos del expediente, incluidos los cancelados. */
  contratos = input.required<ContratoPanelCliente[]>();

  /**
   * Documentos del expediente (de cualquier fuente). Cada fila enseña los que
   * subió SU constructor. Null: la pantalla no los pasa y la sección no sale.
   */
  documentos = input<ArchivoVM[] | null>(null);

  /** Los documentos aún se están cargando: la sección lo dice en vez de "vacío". */
  documentosCargando = input(false);

  /** Enlace "Ver contrato" en cada fila (el dashboard lo quita). */
  verContrato = input(true);

  private lang = toSignal(
    this.translate.onLangChange.pipe(map(e => e.lang)),
    { initialValue: this.translate.currentLang || 'fr' },
  );

  /** Vigentes primero, en el orden recibido; los cancelados al final. */
  ordenados = computed(() => {
    const cs = this.contratos();
    return [
      ...cs.filter(c => !fueraDeObra(c.estado)),
      ...cs.filter(c =>  fueraDeObra(c.estado)),
    ];
  });

  /**
   * Documentos de cada contrato: los que subió su constructor, por id de
   * contrato. El contrato que adjuntó a su oferta, el primero.
   */
  docsPorContrato = computed(() => {
    const docs = this.documentos() ?? [];
    const porContrato = new Map<string, ArchivoVM[]>();
    for (const c of this.contratos()) {
      const suyos = c.constructor_id
        ? docs.filter(d => d.tipo === 'documento' && d.subidoPor === c.constructor_id)
        : [];
      porContrato.set(c.id, [...suyos.filter(d => d.esContrato), ...suyos.filter(d => !d.esContrato)]);
    }
    return porContrato;
  });

  vigentes   = computed(() => this.contratos().filter(c => !fueraDeObra(c.estado)));
  cancelados = computed(() => this.contratos().length - this.vigentes().length);
  costoTotal = computed(() => this.vigentes().reduce((s, c) => s + c.precio_final, 0));

  serviciosTexto(c: ContratoPanelCliente): string {
    return c.servicios.map(s => this.servicioNombre(s)).filter(Boolean).join(' · ');
  }

  private servicioNombre(s: ServicioContrato): string {
    const lang = this.lang();
    if (lang === 'en') return s.nombre_en || s.nombre_fr || s.nombre_es;
    if (lang === 'fr') return s.nombre_fr || s.nombre_es;
    return s.nombre_es;
  }

  docIcon(mime: string): string {
    if (mime.startsWith('image/')) return 'bi-file-earmark-image';
    if (mime.includes('pdf'))      return 'bi-file-earmark-pdf';
    return 'bi-file-earmark';
  }

  formatPrecio(precio: number): string {
    return new Intl.NumberFormat('fr-CA', {
      style: 'currency', currency: 'CAD', maximumFractionDigits: 0,
    }).format(precio);
  }

  /**
   * Fecha sola (AAAA-MM-DD, como fecha_inicio): tal cual. Instante
   * (timestamptz, como generado_en o firmado_en): su día en Montreal, no en
   * la zona del navegador.
   */
  formatFecha(valor: string | null): string {
    if (!valor) return '—';
    const soloFecha = /^\d{4}-\d{2}-\d{2}$/.test(valor);
    const d = soloFecha ? new Date(`${valor}T00:00:00`) : new Date(valor);
    if (isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat(LOCALES[this.lang()] ?? 'fr-CA', {
      day: 'numeric', month: 'short', year: 'numeric',
      ...(soloFecha ? {} : { timeZone: 'America/Toronto' }),
    }).format(d);
  }

  formatGarantia(anos: number): string {
    const lang = this.lang();
    if (lang === 'fr') return anos === 1 ? '1 an'   : `${anos} ans`;
    if (lang === 'en') return anos === 1 ? '1 year' : `${anos} years`;
    return anos === 1 ? '1 año' : `${anos} años`;
  }
}
