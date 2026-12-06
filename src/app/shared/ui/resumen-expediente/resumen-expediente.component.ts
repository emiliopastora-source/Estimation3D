import {
  ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal, untracked,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../../services/auth-supabase.service';
import {
  ContratoResumen, Destino, Faltante, ResumenExpediente, ResumenExpedienteService, SinAccesoExpediente,
  destinoCodigo, destinoContrato, destinoExpediente, destinoObra,
} from '../../../services/resumen-expediente.service';

const LOCALES: Record<string, string> = { es: 'es-CA', en: 'en-CA', fr: 'fr-CA' };

/** Hoy en Montreal, AAAA-MM-DD: el mínimo que acepta la base para confirmar la fecha. */
function hoyMontreal(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
}

/**
 * Ficha común del expediente, la misma para los cuatro roles.
 *
 * Arriba la próxima acción con su responsable y un enlace directo; debajo el
 * recorrido estimación → oferta → contrato → obra, las tres fechas de inicio
 * (propuesta, confirmada, real), lo que falta con quién lo completa y dónde, y
 * al final los imprevistos y las fichas normativas del servicio.
 *
 * Todo sale del RPC `resumen_expediente`: la base decide qué ve cada rol.
 */
@Component({
  selector: 'app-resumen-expediente',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RouterLink, TranslatePipe],
  templateUrl: './resumen-expediente.component.html',
  styleUrl: './resumen-expediente.component.css',
})
export class ResumenExpedienteComponent {
  private svc       = inject(ResumenExpedienteService);
  private translate = inject(TranslateService);
  private auth      = inject(AuthSupabaseService);

  private uid = toSignal(this.auth.user$.pipe(map(u => u?.id ?? null)), { initialValue: null });

  expedienteId = input.required<string>();
  /** Enlace «Abrir el expediente» en la cabecera: útil fuera de la página del expediente. */
  enlaceExpediente = input(false);
  /** Súbelo para recargar la ficha tras un cambio hecho fuera de ella. */
  recarga = input(0);

  cargado = output<ResumenExpediente>();

  resumen   = signal<ResumenExpediente | null>(null);
  cargando  = signal(true);
  error     = signal(false);
  sinAcceso = signal(false);

  asignando     = signal(false);
  errorAsignar  = signal<string | null>(null);
  confirmandoId = signal<string | null>(null);
  errorFecha    = signal<{ id: string; msg: string } | null>(null);
  fechas        = signal<Record<string, string>>({});

  readonly hoy = hoyMontreal();

  lang = toSignal(
    this.translate.onLangChange.pipe(map(e => e.lang)),
    { initialValue: this.translate.currentLang || 'fr' },
  );

  constructor() {
    effect(() => {
      const id = this.expedienteId();
      this.recarga();
      untracked(() => this.cargar(id));
    });
  }

  async cargar(id = this.expedienteId(), silencioso = false): Promise<void> {
    if (!silencioso) this.cargando.set(true);
    this.error.set(false);
    try {
      const r = await this.svc.resumen(id);
      if (id !== this.expedienteId()) return;
      this.resumen.set(r);
      this.sinAcceso.set(false);
      this.cargado.emit(r);
    } catch (e) {
      if (e instanceof SinAccesoExpediente) this.sinAcceso.set(true);
      else this.error.set(true);
      this.resumen.set(null);
    } finally {
      this.cargando.set(false);
    }
  }

  // ── Próxima acción ────────────────────────────────────────────────────────

  accion = computed(() => this.resumen()?.proxima_accion ?? null);

  destinoAccion = computed((): Destino | null => {
    const r = this.resumen(); const a = this.accion();
    return r && a ? destinoCodigo(r, a.codigo, a.contrato_id) : null;
  });

  contratoAccion = computed((): ContratoResumen | null => {
    const r = this.resumen(); const a = this.accion();
    return r && a?.contrato_id ? r.contratos.find(c => c.id === a.contrato_id) ?? null : null;
  });

  /** Tarea de verificación de firma abierta para el contrato de la acción. */
  tareaFirma = computed(() => {
    const r = this.resumen(); const c = this.contratoAccion();
    return r && c ? r.tareas.find(t => t.contrato_id === c.id && t.tipo === 'verificar_firma' && t.estado === 'abierta') ?? null : null;
  });

  /** Admin o estimador ante un contrato por firmar: pueden asignar el seguimiento de la firma. */
  puedeAsignarFirma = computed(() => {
    const r = this.resumen();
    return !!r && this.accion()?.codigo === 'firmar_contrato'
      && (r.rol === 'administrador' || r.rol === 'estimador');
  });

  esFinal = computed(() => ['cerrado', 'cancelado', 'archivado', 'oferta_no_elegida'].includes(this.accion()?.codigo ?? ''));

  destinoExp = computed(() => { const r = this.resumen(); return r ? destinoExpediente(r) : null; });

  async asignarFirma(): Promise<void> {
    const c = this.contratoAccion();
    if (!c || this.asignando()) return;
    this.asignando.set(true);
    this.errorAsignar.set(null);
    try {
      await this.svc.asignarVerificacionFirma(c.id);
      await this.cargar(this.expedienteId(), true);
    } catch (e) {
      this.errorAsignar.set((e as Error).message);
    } finally {
      this.asignando.set(false);
    }
  }

  // ── Contratos y fechas ────────────────────────────────────────────────────

  destinoContrato(c: ContratoResumen): Destino { return destinoContrato(this.resumen()!, c); }
  destinoObra(c: ContratoResumen): Destino     { return destinoObra(this.resumen()!, c); }

  /** Constructor del contrato o admin, contrato firmado y obra sin empezar. */
  puedeConfirmarFecha(c: ContratoResumen): boolean {
    const r = this.resumen();
    if (!r || c.estado !== 'firmado' || c.obra?.estado !== 'no_iniciado') return false;
    return r.rol === 'administrador' || (r.rol === 'constructor' && c.constructor_id === this.uid());
  }

  valorFecha(c: ContratoResumen): string {
    return this.fechas()[c.id] ?? c.obra?.fecha_inicio_confirmada ?? '';
  }

  ponerFecha(c: ContratoResumen, v: string): void {
    this.fechas.update(f => ({ ...f, [c.id]: v }));
  }

  async confirmarFecha(c: ContratoResumen): Promise<void> {
    const v = this.valorFecha(c);
    if (!v || this.confirmandoId()) return;
    if (v < this.hoy) {
      this.errorFecha.set({ id: c.id, msg: this.translate.instant('resumen.fecha_pasada') });
      return;
    }
    this.confirmandoId.set(c.id);
    this.errorFecha.set(null);
    try {
      await this.svc.confirmarFechaInicio(c.id, v);
      this.fechas.update(f => { const n = { ...f }; delete n[c.id]; return n; });
      await this.cargar(this.expedienteId(), true);
    } catch (e) {
      this.errorFecha.set({ id: c.id, msg: (e as Error).message });
    } finally {
      this.confirmandoId.set(null);
    }
  }

  // ── Faltantes ─────────────────────────────────────────────────────────────

  destinoFaltante(f: Faltante): Destino | null {
    const r = this.resumen();
    return r ? destinoCodigo(r, f.codigo, f.contrato_id) : null;
  }

  /** Nombre del constructor para distinguir faltantes cuando hay varios contratos. */
  constructorDe(contratoId?: string | null): string | null {
    const r = this.resumen();
    if (!r || !contratoId || r.contratos.length < 2) return null;
    return r.contratos.find(c => c.id === contratoId)?.constructor_nombre ?? null;
  }

  esYo(responsableId?: string | null): boolean {
    return !!responsableId && responsableId === this.uid();
  }

  // ── Formato ───────────────────────────────────────────────────────────────

  titulo(x: { titulo_es: string; titulo_en: string; titulo_fr: string }): string {
    const l = this.lang();
    return (l === 'en' ? x.titulo_en : l === 'fr' ? x.titulo_fr : x.titulo_es) || x.titulo_es;
  }

  servicio(): string {
    const s = this.resumen()?.expediente.servicio;
    if (!s) return '';
    const l = this.lang() as 'es' | 'en' | 'fr';
    return s[l] || s.es;
  }

  dinero(n: number | null | undefined): string {
    if (n == null) return '—';
    return new Intl.NumberFormat(LOCALES[this.lang()] ?? 'fr-CA', {
      style: 'currency', currency: 'CAD', maximumFractionDigits: 0,
    }).format(Number(n));
  }

  /** Las fechas sin hora (AAAA-MM-DD) se leen como fecha local, no como medianoche UTC. */
  fecha(s: string | null | undefined): string {
    if (!s) return '—';
    const d = s.length === 10 ? new Date(`${s}T12:00:00`) : new Date(s);
    if (isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat(LOCALES[this.lang()] ?? 'fr-CA', {
      day: 'numeric', month: 'short', year: 'numeric',
      ...(s.length === 10 ? {} : { timeZone: 'America/Toronto' }),
    }).format(d);
  }

  pct(n: number | null | undefined): number {
    return Math.min(100, Math.max(0, Math.round(Number(n ?? 0))));
  }
}
