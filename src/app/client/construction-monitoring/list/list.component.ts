import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute } from '@angular/router';
import { RealtimeChannel } from '@supabase/supabase-js';
import { TranslatePipe } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../../services/auth-supabase.service';
import { ContratoService } from '../../../services/contrato.service';
import { ObraVmService } from '../../../services/obra-vm.service';
import { ObraVM } from '../../../models';
import { ObraCardComponent } from '../../../shared/construction-monitoring/obra-card.component';
import { ExpedientePanelComponent } from '../../../shared/ui/expediente-panel/expediente-panel.component';

// Estados de contrato que tienen seguimiento de obra visible para el cliente.
const ESTADOS_OBRA = ['firmado', 'en_ejecucion', 'completado'];

@Component({
    selector: 'app-client-construction-monitoring-list',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [TranslatePipe, ObraCardComponent, ExpedientePanelComponent],
    templateUrl: './list.component.html',
    styleUrl: './list.component.css'
})
export class ClientConstructionMonitoringListComponent implements OnInit, OnDestroy {
  private auth            = inject(AuthSupabaseService);
  private contratoService = inject(ContratoService);
  private obraVm          = inject(ObraVmService);

  private user = toSignal(this.auth.user$);

  obras    = signal<ObraVM[]>([]);
  cargando = signal(true);
  error    = signal<string | null>(null);

  // ── Agrupación por expediente (acordeón, como Mis documentos) ──────────────
  /** Expedientes abiertos. En la primera carga, el primero; luego, lo que elija el usuario. */
  expandidos = signal<ReadonlySet<string>>(new Set());
  private expansionInicial = false;

  /** Enlace profundo ?contrato=…: abre su expediente, centra la obra y la resalta. */
  private route = inject(ActivatedRoute);
  resaltado = signal<string | null>(this.route.snapshot.queryParamMap.get('contrato'));

  /** Una entrada por expediente, en el orden de las obras (la más reciente primero). */
  grupos = computed(() => {
    const porExp = new Map<string, ObraVM[]>();
    for (const o of this.obras()) porExp.set(o.expedienteNumero, [...(porExp.get(o.expedienteNumero) ?? []), o]);
    return [...porExp.entries()].map(([numero, obras]) => ({
      numero,
      obras,
      avanceMedio: Math.round(obras.reduce((s, o) => s + o.avanceGlobal, 0) / obras.length),
      terminadas:  obras.filter(o => this.terminada(o)).length,
    }));
  });

  resumen = computed(() => {
    const os = this.obras();
    const terminadas = os.filter(o => this.terminada(o)).length;
    return { obras: os.length, enCurso: os.length - terminadas, terminadas, expedientes: this.grupos().length };
  });

  /** Obra al 100 % o contrato ya completado. */
  terminada(o: ObraVM): boolean {
    return o.avanceGlobal >= 100 || o.estadoContrato === 'completado';
  }

  toggle(numero: string): void {
    this.expandidos.update(set => {
      const next = new Set(set);
      if (next.has(numero)) next.delete(numero); else next.add(numero);
      return next;
    });
  }

  isExpandido(numero: string): boolean { return this.expandidos().has(numero); }

  // Realtime: refresco en vivo al arrancar la obra o registrarse un parte.
  private channels: RealtimeChannel[] = [];
  private reporteChannel: RealtimeChannel | null = null;
  private reporteSegKey = '';
  private recargaTimer: ReturnType<typeof setTimeout> | null = null;

  // ── Ciclo de vida ─────────────────────────────────────────────────────────

  async ngOnInit(): Promise<void> {
    const userId = this.user()?.id;
    if (!userId) { this.cargando.set(false); return; }

    await this.cargar(userId, true);
    this.suscribirContrato(userId);
    this.sincronizarCanalReportes(userId);
  }

  ngOnDestroy(): void {
    if (this.recargaTimer) clearTimeout(this.recargaTimer);
    for (const ch of this.channels) this.auth.client.removeChannel(ch);
    this.channels = [];
    if (this.reporteChannel) {
      this.auth.client.removeChannel(this.reporteChannel);
      this.reporteChannel = null;
    }
  }

  private async cargar(userId: string, mostrarSpinner: boolean): Promise<void> {
    if (mostrarSpinner) this.cargando.set(true);
    try {
      const contratos = await this.contratoService.getMisContratos(userId);
      const conObra   = contratos.filter(c => ESTADOS_OBRA.includes(c.estado));

      const vms = await this.obraVm.construirObras(conObra);
      this.obras.set(
        vms.sort((a, b) => b.ultimaActualizacion.localeCompare(a.ultimaActualizacion)),
      );
      if (!this.expansionInicial && this.grupos().length) {
        this.expansionInicial = true;
        const destino = this.resaltado();
        const grupo   = destino ? this.grupos().find(g => g.obras.some(o => o.contratoId === destino)) : null;
        this.expandidos.set(new Set([(grupo ?? this.grupos()[0]).numero]));
        if (grupo) {
          setTimeout(() => document.getElementById(`obra-${destino}`)
            ?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
        }
      }
      this.error.set(null);
    } catch (e: unknown) {
      this.error.set(e instanceof Error ? e.message : String(e));
    } finally {
      if (mostrarSpinner) this.cargando.set(false);
    }
  }

  // ── Realtime ────────────────────────────────────────────────────────────────

  // Cambios de estado del contrato (p. ej. arranque firmado → en_ejecucion,
  // o completado / cancelado, que añaden o quitan obras de la lista).
  private suscribirContrato(userId: string): void {
    this.channels.push(
      this.auth.client
        .channel(`cm-list-ctr-${userId}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'contrato', filter: `cliente_id=eq.${userId}` },
          () => this.programarRecarga(userId),
        )
        .subscribe(),
    );
  }

  // Partes diarios: el canal se acota a los seguimiento_id de las obras
  // cargadas (filtro de servidor), evitando escuchar toda la tabla. Se
  // re-suscribe solo cuando cambia el conjunto de obras.
  private sincronizarCanalReportes(userId: string): void {
    const ids = [...new Set(this.obras().map(o => o.seguimientoId))].sort();
    const key = ids.join(',');
    if (key === this.reporteSegKey) return;
    this.reporteSegKey = key;

    if (this.reporteChannel) {
      this.auth.client.removeChannel(this.reporteChannel);
      this.reporteChannel = null;
    }
    if (!ids.length) return;

    this.reporteChannel = this.auth.client
      .channel(`cm-list-rep-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'reporte_diario', filter: `seguimiento_id=in.(${ids.join(',')})` },
        () => this.programarRecarga(userId),
      )
      .subscribe();
  }

  // Agrupa ráfagas de eventos en una sola recarga en segundo plano (sin spinner).
  private programarRecarga(userId: string): void {
    if (this.recargaTimer) clearTimeout(this.recargaTimer);
    this.recargaTimer = setTimeout(async () => {
      this.recargaTimer = null;
      await this.cargar(userId, false);
      this.sincronizarCanalReportes(userId);
    }, 600);
  }
}
