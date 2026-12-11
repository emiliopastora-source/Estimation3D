import { afterNextRender, inject } from '@angular/core';
import { ActivatedRoute } from '@angular/router';

/**
 * El router no reinicia el scroll entre páginas (`scrollPositionRestoration`
 * sigue desactivado en app.config.ts): al llegar a una página pública desde el
 * pie de otra, se abría ya desplazada hasta el fondo. Sin fragmento en la URL
 * la página empieza arriba; con fragmento (`/#processus`, `/entrepreneurs#form`)
 * el ancla la resuelve el router.
 *
 * `behavior: 'instant'` porque el reboot de Bootstrap pone
 * `scroll-behavior: smooth` en :root y el salto se vería animado.
 *
 * Llamar desde el constructor del componente (contexto de inyección).
 */
export function startAtTop(): void {
  const route = inject(ActivatedRoute);
  afterNextRender(() => {
    if (!route.snapshot.fragment) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  });
}
