import { DOCUMENT } from '@angular/common';
import { DestroyRef, ElementRef, Signal, afterNextRender, inject, signal } from '@angular/core';

/** Desde este ancho los enlaces van en la cabecera y el menú no existe (accueil-base.css). */
const DESKTOP = '(min-width: 1360px)';

export interface MobileMenu {
  readonly open: Signal<boolean>;
  toggle(): void;
}

/**
 * Menú de la cabecera de las páginas públicas por debajo de 1360 px: el botón
 * `.hdr-menu-btn` despliega `.navlinks` como panel bajo la cabecera (estilos en
 * `styles/accueil-base.css`). Se cierra al elegir una opción, al pulsar fuera,
 * con Escape (el foco vuelve al botón) y al pasar a ancho de escritorio.
 *
 * Se llama en el contexto de inyección del componente de la página.
 */
export function mobileMenu(): MobileMenu {
  const open = signal(false);
  const host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  const doc = inject(DOCUMENT);
  const destroyRef = inject(DestroyRef);

  afterNextRender(() => {
    const onClick = (e: MouseEvent): void => {
      if (!open()) return;
      const target = e.target as Element | null;
      if (!target || target.closest('.hdr-menu-btn')) return;
      // Un clic en el hueco del panel no lo cierra; en una opción, sí.
      if (target.closest('.navlinks') && !target.closest('a, button')) return;
      open.set(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || !open()) return;
      open.set(false);
      host.querySelector<HTMLElement>('.hdr-menu-btn')?.focus();
    };
    const wide = matchMedia(DESKTOP);
    const onWide = (): void => { if (wide.matches) open.set(false); };

    doc.addEventListener('click', onClick);
    doc.addEventListener('keydown', onKey);
    wide.addEventListener('change', onWide);
    destroyRef.onDestroy(() => {
      doc.removeEventListener('click', onClick);
      doc.removeEventListener('keydown', onKey);
      wide.removeEventListener('change', onWide);
    });
  });

  return { open: open.asReadonly(), toggle: () => open.update(v => !v) };
}
