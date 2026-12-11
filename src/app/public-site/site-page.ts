/** Páginas públicas con la cabecera y el pie del diseño «Accueil». */
export type SitePage = 'home' | 'pros' | 'journal' | 'legal';

/** Acción principal de cada página: botón de la cabecera y de la barra móvil. */
export type PageCta =
  /** La landing abre su formulario: la página escucha `(visit)`. */
  | { readonly kind: 'visit'; readonly label: string }
  /** Sección de la propia página. */
  | { readonly kind: 'section'; readonly label: string; readonly id: string }
  /** Otra página. */
  | { readonly kind: 'link'; readonly label: string; readonly path: string; readonly fragment: string };

export const PAGE_CTA: Readonly<Record<SitePage, PageCta>> = {
  home: { kind: 'visit', label: 'home.nav.cta' },
  pros: { kind: 'section', label: 'landing.footer.apply', id: 'form' },
  // `/#dossier` abre el formulario de visita de la landing.
  journal: { kind: 'link', label: 'home.nav.cta', path: '/', fragment: 'dossier' },
  legal: { kind: 'link', label: 'home.nav.cta', path: '/', fragment: 'dossier' },
};

/**
 * Desplazamiento suave a una sección de la página en la que está `from` (sin
 * animación con movimiento reducido). Se busca dentro de la página y no en
 * `document`: la parte autenticada de la app puede tener ids iguales montados a
 * la vez. El `scroll-margin-top` de la sección deja sitio a la cabecera fija.
 */
export function scrollToSection(from: Element, id: string, event?: Event): void {
  event?.preventDefault();
  const page = from.closest('.e3-accueil') ?? from.ownerDocument;
  const el = page.querySelector<HTMLElement>('#' + id);
  if (!el) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}
