import {
  ChangeDetectionStrategy, Component, ElementRef, computed, input, output, signal, viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { TranslatePipe } from '@ngx-translate/core';
import { ArchivoVM } from '../../../services/documentos-cliente.service';
import { FILE_LIMITS } from '../../validators/file.validator';

/** Aviso de la galería: clave de traducción y, si hace falta, un número. */
export interface AvisoFotos {
  key: string;
  n?: number;
}

/**
 * Fotos e imágenes que el cliente adjuntó al expediente: una hoja de contactos
 * (miniaturas cuadradas) y un visor modal con anterior / siguiente.
 *
 * Con `editable`, el cliente agrega fotos (`agregar`) y borra las suyas
 * (`eliminar`). La galería sólo pinta: subir, validar y borrar lo hace quien
 * la usa, que le devuelve el estado (`subiendo`, `eliminandoId`, `aviso`).
 */
@Component({
  selector: 'app-fotos-expediente',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, TranslatePipe],
  templateUrl: './fotos-expediente.component.html',
  styleUrl: './fotos-expediente.component.css',
})
export class FotosExpedienteComponent {
  private visor    = viewChild<ElementRef<HTMLDialogElement>>('visor');
  private selector = viewChild<ElementRef<HTMLInputElement>>('selector');

  /** Fotos del cliente, ya resueltas (URL lista para abrir). */
  fotos = input.required<ArchivoVM[]>();

  /** Aún no han llegado: miniaturas de relleno en vez del estado vacío. */
  cargando = input(false);

  /** El cliente puede agregar y borrar (no en un expediente archivado). */
  editable = input(false);

  /** Hay una subida en curso. */
  subiendo = input(false);

  /** Id de la foto que se está borrando; con cualquiera en curso no se borra otra. */
  eliminandoId = input<string | null>(null);

  /** Error de la última subida o borrado; null sin error. */
  aviso = input<AvisoFotos | null>(null);

  /** Archivos elegidos para subir (sin validar: lo hace quien escucha). */
  agregar = output<File[]>();

  /** Foto propia que el cliente quiere borrar. */
  eliminar = output<ArchivoVM>();

  readonly aceptados = FILE_LIMITS.FOTO.types.join(',');

  /** Índice de la foto abierta en el visor; null con el visor cerrado. */
  abierta = signal<number | null>(null);

  /** Ids cuya miniatura no se pudo pintar (formato no previsualizable). */
  private fallidas = signal<ReadonlySet<string>>(new Set());

  readonly relleno = [0, 1, 2, 3, 4, 5];

  actual = computed(() => {
    const i = this.abierta();
    return i === null ? null : this.fotos()[i] ?? null;
  });

  // ── Agregar / eliminar ────────────────────────────────────────────────────

  elegirArchivos(): void {
    if (!this.subiendo()) this.selector()?.nativeElement.click();
  }

  alElegir(ev: Event): void {
    const el = ev.target as HTMLInputElement;
    const files = Array.from(el.files ?? []);
    el.value = '';            // permite volver a elegir el mismo archivo
    if (files.length) this.agregar.emit(files);
  }

  puedeEliminar(f: ArchivoVM): boolean {
    return this.editable() && f.esPropio;
  }

  pedirEliminar(f: ArchivoVM): void {
    if (this.puedeEliminar(f) && this.eliminandoId() === null) this.eliminar.emit(f);
  }

  // ── Miniaturas ────────────────────────────────────────────────────────────

  fallida(id: string): boolean {
    return this.fallidas().has(id);
  }

  marcarFallida(id: string): void {
    this.fallidas.update(s => new Set(s).add(id));
  }

  // ── Visor ─────────────────────────────────────────────────────────────────

  abrir(i: number): void {
    this.abierta.set(i);
    const dlg = this.visor()?.nativeElement;
    if (dlg && !dlg.open) dlg.showModal();
  }

  cerrar(): void {
    this.visor()?.nativeElement.close();
  }

  /** El <dialog> se cerró (botón, Esc o fondo): el foco vuelve solo a la miniatura. */
  alCerrar(): void {
    this.abierta.set(null);
  }

  mover(paso: number): void {
    const n = this.fotos().length;
    const i = this.abierta();
    if (i === null || n < 2) return;
    this.abierta.set((i + paso + n) % n);
  }

  teclado(ev: KeyboardEvent): void {
    if (ev.key === 'ArrowRight') { ev.preventDefault(); this.mover(1); }
    if (ev.key === 'ArrowLeft')  { ev.preventDefault(); this.mover(-1); }
  }

  /** Clic en el fondo (no en la foto ni en un botón) cierra el visor. */
  clicFondo(ev: MouseEvent): void {
    if ((ev.target as HTMLElement | null)?.hasAttribute('data-fondo')) this.cerrar();
  }
}
