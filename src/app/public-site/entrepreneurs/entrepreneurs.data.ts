/**
 * Contenido estructural de la página Entrepreneurs. Aquí sólo viven
 * identificadores: el texto está en `assets/i18n/*.json` bajo
 * `entrepreneurs.*`, y la cabecera y el pie comparten las claves `home.*` y
 * `landing.*` de la landing.
 */

export { EMAIL, LANG_NAMES, MEDIA, PHONE } from '../../landing-page/landing.data';

/** Imagen del hero: plano 3D de un dossier real (Jolicoeur). */
export const PLAN_IMAGE = 'assets/landing/accueil/plan-3d-jolicoeur.webp';

/** El problema — cuatro situaciones que vive hoy el entrepreneur. */
export const PROBLEM_CELLS: readonly string[] = ['estimer', 'temps', 'opaque', 'visibilite'];

/** El proceso — cuatro etapas, numeradas 01–04 en pantalla. */
export const STEPS: readonly string[] = ['dossier', 'soumission', 'execution', 'paiement'];

/** Lo que obtiene — seis ventajas. */
export const BENEFITS: readonly string[] = [
  'prequalifies', 'sans-visite', 'concurrence', 'documentation', 'suivi', 'reputation',
];

/** Exigencias — seis líneas con marca de verificación. */
export const REQUIREMENTS: readonly string[] = [
  'rbq', 'assurance', 'certifications', 'rapports', 'protocoles', 'disponibilite',
];

export interface SpecialtySlot {
  /** Sufijo de `entrepreneurs.specs.items.*`. */
  readonly id: string;
  /**
   * Sufijo de `entrepreneurs.specs.avail.*`. `full` pinta la etiqueta apagada:
   * es el único estado que no ofrece plaza.
   */
  readonly avail: 'p1' | 'p2' | 'p3' | 'full';
}

/** Seis dominios y sus plazas del piloto 2026. */
export const SPECIALTY_SLOTS: readonly SpecialtySlot[] = [
  { id: 'moisissures', avail: 'p2' },
  { id: 'eau',         avail: 'p3' },
  { id: 'amiante',     avail: 'p1' },
  { id: 'demolition',  avail: 'full' },
  { id: 'isolation',   avail: 'p2' },
  { id: 'fondations',  avail: 'p1' },
];

/** Preguntas frecuentes, en el orden en que se muestran. */
export const FAQ_IDS: readonly string[] = [
  'cout', 'attribution', 'obligation', 'paiement', 'imprevu',
];
