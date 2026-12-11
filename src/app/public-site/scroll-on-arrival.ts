import { afterNextRender, inject } from '@angular/core';
import { ViewportScroller } from '@angular/common';
import { ActivatedRoute } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { take } from 'rxjs';

/**
 * Dónde queda el scroll al llegar a una página pública. Llamar desde el
 * constructor del componente (contexto de inyección).
 *
 * - Sin fragmento, la página empieza arriba. El router no reinicia el scroll
 *   entre páginas (`scrollPositionRestoration` sigue desactivado en
 *   app.config.ts): al llegar desde el pie de otra página, ésta se abría ya
 *   desplazada hasta el fondo. `behavior: 'instant'` porque el reboot de
 *   Bootstrap pone `scroll-behavior: smooth` en :root.
 * - Con fragmento (`/entrepreneurs#form`, `/mentions-legales#ml-privacy`), el
 *   ancla la resuelve el router. Pero en una carga completa salta antes de que
 *   lleguen las traducciones y las fuentes, el contenido de arriba crece y el
 *   ancla se queda corta: se repite el salto cuando ya está todo pintado.
 */
export function scrollOnArrival(): void {
  const route = inject(ActivatedRoute);
  const scroller = inject(ViewportScroller);
  const translate = inject(TranslateService);

  afterNextRender(() => {
    const fragment = route.snapshot.fragment;
    if (!fragment) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      return;
    }
    // `get` emite en cuanto el idioma actual está cargado (al momento si ya lo estaba).
    translate.get('home.nav.cta').pipe(take(1)).subscribe(() => {
      void document.fonts.ready.then(() =>
        requestAnimationFrame(() => scroller.scrollToAnchor(fragment, { behavior: 'instant' })));
    });
  });
}
