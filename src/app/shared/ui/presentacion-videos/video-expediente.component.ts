import {
  ChangeDetectionStrategy, Component, ElementRef, OnInit, computed, inject, input, signal, viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { LangService } from '../../../services/lang.service';
import { PerfilVideoService, VideoError } from '../../../services/perfil-video.service';
import { ToastService } from '../../../services/toast.service';
import { GrabacionVideoService } from '../../../services/grabacion-video.service';
import { DbPerfilVideo } from '../../../types/supabase';
import { ReproductorVideoComponent } from './reproductor-video.component';
import {
  TAMANO_MAX_BYTES, TIPOS_VIDEO, formatoDuracion, formatoRelativo, formatoTamano, leerMetadatos,
} from './grabacion';

/** Lo que está en marcha; mientras tanto no se aceptan otras acciones. */
type Tarea = { tipo: 'subiendo'; titulo: string } | { tipo: 'guardando' } | { tipo: 'quitando' };

/**
 * Video con el que el estimador o el constructor se presenta en un expediente
 * (opcional).
 *
 * Lo graba (pantalla, cámara o ambas), lo sube o elige uno de su biblioteca.
 * Grabar lo hace el grabador del armazón (`GrabacionVideoService`): sigue
 * aunque se navegue a otra página y, al terminar, el video queda en el
 * expediente igual.
 * Lo nuevo se guarda primero en la biblioteca (`perfil_video`) y después se
 * enlaza al expediente (`expediente_video`); quitarlo del expediente no lo
 * borra de la biblioteca. Cada acción se guarda al momento, fuera del
 * formulario de la estimación.
 *
 * Con `editable` en falso (p. ej. una oferta que ya no está pendiente) sólo
 * se ve el video que hay, sin acciones.
 *
 * Con `admin`, el administrador gestiona el video de otra persona (p. ej. el
 * del estimador en admin/file/edit): sólo elige, cambia o quita entre los
 * videos que esa persona ya tiene; no graba ni sube en su nombre.
 */
@Component({
    selector: 'app-video-expediente',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [TranslatePipe, ReproductorVideoComponent],
    templateUrl: './video-expediente.component.html',
    styleUrls: ['./video-slot.css', './video-expediente.component.css'],
    host: { '[class.ve--compacto]': 'compacto()' }
})
export class VideoExpedienteComponent implements OnInit {
  private readonly service   = inject(PerfilVideoService);
  private readonly toast     = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly lang      = inject(LangService);
  protected readonly grabacion = inject(GrabacionVideoService);

  readonly expedienteId = input.required<string>();
  /** Quien se presenta (estimador o constructor): dueño de la biblioteca. */
  readonly perfilId     = input.required<string>();
  /** Número del expediente, para titular lo que se graba aquí. */
  readonly numero       = input('');
  /** Falso: sólo se ve el video que hay (sin grabar, subir, elegir ni quitar). */
  readonly editable     = input(true);
  /**
   * El administrador gestiona el video de otra persona: sólo con los videos
   * que ya tiene (sin grabar ni subir) y con textos en tercera persona.
   */
  readonly admin        = input(false);
  /** Nombre de quien se presenta, para los textos del modo `admin`. */
  readonly nombre       = input('');
  /** Falso: sin el párrafo que explica qué es el video (columnas estrechas). */
  readonly explicacion  = input(true);
  /**
   * Miniatura pequeña junto al título a cualquier ancho, en vez de apilada a
   * todo lo ancho en columnas estrechas: para formularios donde la altura
   * cuenta (p. ej. la tarjeta de la oferta en admin/offer/edit).
   */
  readonly compacto     = input(false);

  /**
   * Prefijo de los id del diálogo. Puede haber varios en la misma página (el
   * del estimador y el de cada constructor en admin/file/edit): con id fijos,
   * los `aria-labelledby` apuntarían al diálogo de otro.
   */
  private static instancias = 0;
  readonly uid = `ve${++VideoExpedienteComponent.instancias}`;

  private readonly archivoInput = viewChild.required<ElementRef<HTMLInputElement>>('archivoInput');
  private readonly dlgElegir    = viewChild.required<ElementRef<HTMLDialogElement>>('dlgElegir');

  readonly maxTamano = formatoTamano(TAMANO_MAX_BYTES);

  readonly actual     = signal<DbPerfilVideo | null>(null);
  readonly biblioteca = signal<DbPerfilVideo[]>([]);
  readonly miniaturas = signal<Record<string, string>>({});
  readonly cargando   = signal(true);
  readonly errorCarga = signal(false);
  readonly tarea      = signal<Tarea | null>(null);
  readonly abierto    = signal<DbPerfilVideo | null>(null);
  readonly elegido    = signal<string | null>(null);

  /** Los de la biblioteca que se pueden poner en lugar del actual. */
  readonly otros = computed(() => this.biblioteca().filter(v => v.id !== this.actual()?.id));
  /** Grabación para este expediente que se está subiendo (pudo empezar en otra página). */
  private readonly subidaGrabacion = computed(() => this.grabacion.subidas().find(s =>
    s.destino.expedienteId === this.expedienteId() && s.destino.perfilId === this.perfilId()) ?? null);
  readonly ocupado = computed(() => this.tarea() !== null || !!this.subidaGrabacion());
  /** Título de lo que se está subiendo (grabación o archivo), si hay. */
  readonly subiendo = computed(() => {
    const t = this.tarea();
    return t?.tipo === 'subiendo' ? t.titulo : this.subidaGrabacion()?.titulo ?? null;
  });

  constructor() {
    // Una grabación de esta persona terminó de guardarse: entra en su
    // biblioteca y, si se grabó para este expediente, pasa a ser la de aquí.
    this.grabacion.guardadas$.pipe(takeUntilDestroyed()).subscribe(g => {
      if (g.destino.perfilId !== this.perfilId()) return;
      void this.alGuardarGrabacion(g.video, g.enlazado && g.destino.expedienteId === this.expedienteId());
    });
  }

  ngOnInit(): void {
    void this.cargar();
  }

  async cargar(): Promise<void> {
    this.cargando.set(true);
    this.errorCarga.set(false);
    try {
      // Sin edición no hace falta la biblioteca: sólo el video del expediente.
      const [actual, biblioteca] = await Promise.all([
        this.service.deExpediente(this.expedienteId(), this.perfilId()),
        this.editable() ? this.service.listar(this.perfilId()) : Promise.resolve([]),
      ]);
      this.actual.set(actual);
      this.biblioteca.set(biblioteca);
      const conMiniatura = actual && !biblioteca.some(v => v.id === actual.id) ? [actual, ...biblioteca] : biblioteca;
      this.miniaturas.set(await this.service.urlsMiniaturas(conMiniatura).catch(() => ({})));
    } catch (e) {
      console.error('[VideoExpediente] cargar:', e);
      this.errorCarga.set(true);
    } finally {
      this.cargando.set(false);
    }
  }

  // ── Formato ──────────────────────────────────────────────────────────────

  duracion(v: DbPerfilVideo): string { return formatoDuracion(v.duracion_ms); }
  relativo(v: DbPerfilVideo): string { return formatoRelativo(v.creado_en, this.lang.current()); }
  origen(v: DbPerfilVideo): string {
    return v.modo ? `presentation_videos.mode.${v.modo}` : `presentation_videos.origin.${v.origen}`;
  }

  // ── Grabar ───────────────────────────────────────────────────────────────

  grabar(): void {
    if (!this.editable() || this.admin() || this.ocupado() || this.grabacion.enCurso()) return;
    this.grabacion.abrir({
      perfilId:     this.perfilId(),
      expedienteId: this.expedienteId(),
      numero:       this.numero() || undefined,
    });
  }

  private async alGuardarGrabacion(video: DbPerfilVideo, enlazado: boolean): Promise<void> {
    this.biblioteca.update(l => [video, ...l.filter(x => x.id !== video.id)]);
    const urls = await this.service.urlsMiniaturas([video]).catch(() => ({}));
    this.miniaturas.update(m => ({ ...m, ...urls }));
    if (enlazado) this.actual.set(video);
  }

  // ── Subir ────────────────────────────────────────────────────────────────

  subir(): void {
    if (this.editable() && !this.admin() && !this.ocupado()) this.archivoInput().nativeElement.click();
  }

  async alElegirArchivo(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const archivo = input.files?.[0];
    input.value = '';
    if (!archivo) return;

    if (!TIPOS_VIDEO.includes(archivo.type)) {
      this.toast.show(this.translate.instant('presentation_videos.errors.formato_file', { nombre: archivo.name }), 'danger');
      return;
    }
    if (archivo.size > TAMANO_MAX_BYTES) {
      this.toast.show(this.translate.instant('presentation_videos.errors.muy_grande_file', {
        nombre: archivo.name, max: this.maxTamano,
      }), 'danger');
      return;
    }

    const titulo = archivo.name.replace(/\.[^.]+$/, '').trim() || archivo.name;
    this.tarea.set({ tipo: 'subiendo', titulo });
    let video: DbPerfilVideo;
    try {
      const meta = await leerMetadatos(archivo);
      video = await this.service.crear({
        perfilId:   this.perfilId(),
        titulo,
        archivo,
        miniatura:  meta.miniatura,
        duracionMs: meta.duracionMs,
        ancho:      meta.ancho,
        alto:       meta.alto,
        origen:     'subida',
        modo:       null,
      });
    } catch (e) {
      this.tarea.set(null);
      this.toast.show(this.mensajeError(e), 'danger');
      return;
    }
    await this.agregarYUsar(video);
  }

  /** Lo recién creado entra en la biblioteca y pasa a ser el del expediente. */
  private async agregarYUsar(video: DbPerfilVideo): Promise<void> {
    this.biblioteca.update(l => [video, ...l.filter(x => x.id !== video.id)]);
    const urls = await this.service.urlsMiniaturas([video]).catch(() => ({}));
    this.miniaturas.update(m => ({ ...m, ...urls }));
    // Ya está en la biblioteca: si falla el enlace, se puede elegir después.
    await this.usar(video, 'expediente_video.errors.attach_saved');
  }

  // ── Elegir de la biblioteca ──────────────────────────────────────────────

  abrirBiblioteca(): void {
    if (!this.editable() || this.ocupado()) return;
    this.elegido.set(this.otros()[0]?.id ?? null);
    this.dlgElegir().nativeElement.showModal();
  }

  async confirmarEleccion(e: Event): Promise<void> {
    e.preventDefault();
    const video = this.otros().find(v => v.id === this.elegido());
    if (!video) return;
    if (await this.usar(video, 'expediente_video.errors.attach')) {
      this.dlgElegir().nativeElement.close();
    }
  }

  cerrarBiblioteca(): void {
    if (!this.ocupado()) this.dlgElegir().nativeElement.close();
  }

  private async usar(video: DbPerfilVideo, claveError: string): Promise<boolean> {
    this.tarea.set({ tipo: 'guardando' });
    try {
      await this.service.usarEnExpediente(this.expedienteId(), this.perfilId(), video.id);
      this.actual.set(video);
      this.toast.show(this.translate.instant('expediente_video.toast.attached'), 'success', 3000);
      return true;
    } catch (e) {
      console.error('[VideoExpediente] usar:', e);
      this.toast.show(this.translate.instant(claveError), 'danger', 8000);
      return false;
    } finally {
      this.tarea.set(null);
    }
  }

  // ── Quitar ───────────────────────────────────────────────────────────────

  async quitar(): Promise<void> {
    if (!this.editable() || !this.actual() || this.ocupado()) return;
    this.tarea.set({ tipo: 'quitando' });
    try {
      await this.service.quitarDeExpediente(this.expedienteId(), this.perfilId());
      this.actual.set(null);
      const aviso = this.admin()
        ? this.translate.instant('expediente_video.admin.removed', { nombre: this.nombre() })
        : this.translate.instant('expediente_video.toast.removed');
      this.toast.show(aviso, 'success', 3000);
    } catch (e) {
      console.error('[VideoExpediente] quitar:', e);
      this.toast.show(this.translate.instant('expediente_video.errors.remove'), 'danger');
    } finally {
      this.tarea.set(null);
    }
  }

  // ── Ver ──────────────────────────────────────────────────────────────────

  /** El título se cambia desde el reproductor: se refleja aquí y en la lista. */
  alCambiar(v: DbPerfilVideo): void {
    this.biblioteca.update(l => l.map(x => (x.id === v.id ? v : x)));
    if (this.actual()?.id === v.id) this.actual.set(v);
  }

  private mensajeError(e: unknown): string {
    const code = e instanceof VideoError ? e.code : 'guardado';
    return this.translate.instant(`presentation_videos.errors.${code}`, { max: this.maxTamano });
  }
}
