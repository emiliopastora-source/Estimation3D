/**
 * Contenido estructural de la página «Mentions légales». Sólo identificadores:
 * el texto vive en `assets/i18n/*.json` bajo `home.legal.*` (era una sección de
 * la landing), y la cabecera y el pie comparten las claves `home.*` y
 * `landing.*`.
 */

export { EMAIL, LANG_NAMES, MEDIA, PHONE } from '../../landing-page/landing.data';

/** Bloques con su número de párrafos (home.legal.<key>_t / _p<n>). */
export const LEGAL_BLOCKS: readonly { key: string; paragraphs: readonly string[]; phoneAfter?: string }[] = [
  { key: 'publisher', paragraphs: ['1', '2'], phoneAfter: '2' },
  { key: 'nature', paragraphs: ['1', '2'] },
  { key: 'price', paragraphs: ['1'] },
  { key: 'media', paragraphs: ['1', '2'] },
  { key: 'privacy', paragraphs: ['1', '2'], phoneAfter: '2' },
  { key: 'ip', paragraphs: ['1'] },
] as const;
