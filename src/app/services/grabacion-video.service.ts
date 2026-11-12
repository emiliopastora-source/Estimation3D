import { Injectable, inject, signal } from '@angular/core';
import { Subject } from 'rxjs';
import { TranslateService } from '@ngx-translate/core';
import { LangService } from './lang.service';
import { PerfilVideoService, VideoError } from './perfil-video.service';
import { ToastService } from './toast.service';
import { DbPerfilVideo } from '../types/supabase';
import {
  GrabacionTerminada, TAMANO_MAX_BYTES, formatoTamano, leerMetadatos, nombreDescarga,
} from '../shared/ui/presentacion-videos/grabacion';

/** Para quién se graba y dónde queda lo grabado. */
export interface DestinoGrabacion {
  /** Dueño de la biblioteca (`perfil_video`) donde se guarda el video. */
  perfilId: string;
  /** Si viene, el video además pasa a ser el de este expediente. */
  expedienteId?: string;
  /** Número del expediente, para titular el video. */
  numero?: string;
}

/** Grabación terminada que se está subiendo. */
export interface SubidaGrabacion {
  clave:   string;
  destino: DestinoGrabacion;
  titulo:  string;
}

/** Grabación ya guardada; `enlazado` si además quedó en el expediente del destino. */
export interface GrabacionGuardada {
  destino:  DestinoGrabacion;
  video:    DbPerfilVideo;
  enlazado: boolean;
}

/** Lo que el servicio necesita del grabador montado en el armazón. */
export interface GrabadorRegistrado {
  abrir(): Promise<void>;
}

/**
 * Una sola grabación para toda la app.
 *
 * El grabador vive en el armazón (`AppComponent`), no en la página que lo
 * abre: la grabación sigue al navegar por el menú, y lo grabado se sube y se
 * guarda aunque esa página ya no esté. Las páginas piden grabar con
 * `abrir(destino)`, ven lo que se sube en `subidas` y reciben lo guardado en
 * `guardadas$`.
 *
 * El grabador se carga diferido: sólo la primera vez que alguien pide grabar.
 */
@Injectable({ providedIn: 'root' })
export class GrabacionVideoService {
  private readonly videos    = inject(PerfilVideoService);
  private readonly toast     = inject(ToastService);
  private readonly translate = inject(TranslateService);
  private readonly lang      = inject(LangService);

  /** Alguien pidió grabar: el armazón carga el grabador (va en `@defer`). */
  readonly solicitado = signal(false);
  /** Hay una grabación abierta: preparándose, en curso o terminándose. */
  readonly enCurso    = signal(false);
  /** Grabaciones terminadas que se están subiendo. */
  readonly subidas    = signal<SubidaGrabacion[]>([]);

  private readonly guardadas = new Subject<GrabacionGuardada>();
  readonly guardadas$ = this.guardadas.asObservable();

  private grabador: GrabadorRegistrado | null = null;
  private destino: DestinoGrabacion | null = null;
  /** Se pidió grabar antes de que el grabador terminara de cargarse. */
  private pendiente = false;

  abrir(destino: DestinoGrabacion): void {
    if (this.enCurso()) return;
    this.destino = destino;
    if (this.grabador) {
      void this.grabador.abrir();
      return;
    }
    this.pendiente = true;
    this.solicitado.set(true);
  }

  /** El grabador del armazón ya está montado. */
  registrar(grabador: GrabadorRegistrado): void {
    this.grabador = grabador;
    if (this.pendiente) {
      this.pendiente = false;
      void grabador.abrir();
    }
  }

  desregistrar(grabador: GrabadorRegistrado): void {
    if (this.grabador === grabador) this.grabador = null;
    this.enCurso.set(false);
  }

  /**
   * Sube lo grabado a la biblioteca del destino y, si es de un expediente, lo
   * enlaza. Si la subida falla, la grabación se descarga en el equipo para que
   * no se pierda.
   */
  async guardar(g: GrabacionTerminada): Promise<void> {
    const destino = this.destino;
    if (!destino) return;

    const titulo = destino.numero
      ? this.translate.instant('expediente_video.default_title', { numero: destino.numero })
      : this.translate.instant('presentation_videos.default_title', {
          fecha: new Intl.DateTimeFormat(this.lang.current(), {
            day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
          }).format(new Date()),
        });
    const clave = crypto.randomUUID();
    this.subidas.update(l => [{ clave, destino, titulo }, ...l]);

    try {
      let video: DbPerfilVideo;
      try {
        const meta = g.miniatura ? null : await leerMetadatos(g.blob);
        video = await this.videos.crear({
          perfilId:   destino.perfilId,
          titulo,
          archivo:    g.blob,
          miniatura:  g.miniatura ?? meta?.miniatura ?? null,
          duracionMs: g.duracionMs,
          ancho:      g.ancho,
          alto:       g.alto,
          origen:     'grabacion',
          modo:       g.modo,
        });
      } catch (e) {
        this.descargar(g.blob, nombreDescarga(titulo, g.blob.type));
        const code = e instanceof VideoError ? e.code : 'guardado';
        this.toast.show(
          `${this.translate.instant(`presentation_videos.errors.${code}`, { max: formatoTamano(TAMANO_MAX_BYTES) })} `
          + this.translate.instant('presentation_videos.errors.downloaded_copy'),
          'danger', 9000,
        );
        return;
      }

      let enlazado = false;
      if (destino.expedienteId) {
        try {
          await this.videos.usarEnExpediente(destino.expedienteId, destino.perfilId, video.id);
          enlazado = true;
          this.toast.show(this.translate.instant('expediente_video.toast.attached'), 'success', 3000);
        } catch (e) {
          // Ya está en la biblioteca: se puede elegir después.
          console.error('[GrabacionVideo] enlazar:', e);
          this.toast.show(this.translate.instant('expediente_video.errors.attach_saved'), 'danger', 8000);
        }
      } else {
        this.toast.show(this.translate.instant('presentation_videos.toast.saved'), 'success', 3000);
      }
      this.guardadas.next({ destino, video, enlazado });
    } finally {
      this.subidas.update(l => l.filter(s => s.clave !== clave));
    }
  }

  private descargar(blob: Blob, nombre: string): void {
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: nombre });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
