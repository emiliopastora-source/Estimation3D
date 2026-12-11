/* Datos estructurales de la landing (diseño «Accueil»): rutas de medios, claves
   i18n y correspondencias con la base de datos. El texto vive en
   src/assets/i18n/{fr,en,es}.json bajo el espacio `home`. */

import { Lang } from '../services/lang.service';

const MEDIA_DIR = 'assets/landing/accueil/';

export const MEDIA = {
  logo: MEDIA_DIR + 'logo-estimation3d.webp',
  heroPhoto: MEDIA_DIR + 'technicien-matterport.webp',
  scanVideo: MEDIA_DIR + 'scan-3d.mp4',
  exampleVideo: MEDIA_DIR + 'exemple-capture.mp4',
  examplePoster: MEDIA_DIR + 'exemple-capture-poster.jpg',
  partitionIllustration: MEDIA_DIR + 'cloison-3d.webp',
} as const;

export const PHONE = { href: 'tel:+15145108819', label: '514 510-8819' } as const;
export const EMAIL = 'info@estimation3d.com';

export type ServiceKey = 'mold' | 'asbestos' | 'water' | 'demolition' | 'insulation' | 'renovation';

/**
 * Las seis especialidades que muestra la landing. `codigo` es el de la tabla
 * `servicio`: al pulsar una, el formulario se abre con ese servicio elegido.
 * Si la tabla no lo trae (inactivo, o catálogo local de respaldo), el
 * formulario se abre sin preselección.
 */
export const LANDING_SERVICES: readonly { key: ServiceKey; codigo: string }[] = [
  { key: 'mold', codigo: 'descontaminacion_moho' },
  { key: 'asbestos', codigo: 'desamiantado' },
  { key: 'water', codigo: 'danos_por_agua' },
  { key: 'demolition', codigo: 'demolicion_interior' },
  { key: 'insulation', codigo: 'aislamiento' },
  { key: 'renovation', codigo: 'renovacion_general' },
] as const;

/** Sufijos de clave: home.hero.c<n>_t / _d, home.how.s<n>_t / _d, etc. */
export const HERO_CHIPS = ['1', '2', '3', '4'] as const;
export const STEPS = ['1', '2', '3', '4'] as const;
export const BENEFITS = ['1', '2', '3'] as const;
export const PRO_FEATURES = ['1', '2', '3'] as const;
export const FAQ = ['1', '2', '3'] as const;

/** Filas de la tabla «Détails de la zone»: clave i18n, icono y si lleva aclaración. */
export const MEASURES: readonly { key: string; d: string; note: boolean }[] = [
  { key: 'area', d: 'M4 5h16v14H4zM4 12l7-7M4 19L18 5M10 19l10-10M16 19l4-4', note: false },
  { key: 'length', d: 'M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4', note: false },
  { key: 'height', d: 'M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4', note: false },
  { key: 'thickness', d: 'M10 4v16M14 4v16M2 12h8M14 12h8M6 9l3 3-3 3M18 9l-3 3 3 3', note: true },
  { key: 'volume', d: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12L4 7.5', note: true },
] as const;

/** Bloques de «Mentions légales» con su número de párrafos (home.legal.<key>_t / _p<n>). */
export const LEGAL_BLOCKS: readonly { key: string; paragraphs: readonly string[]; phoneAfter?: string }[] = [
  { key: 'publisher', paragraphs: ['1', '2'], phoneAfter: '2' },
  { key: 'nature', paragraphs: ['1', '2'] },
  { key: 'price', paragraphs: ['1'] },
  { key: 'media', paragraphs: ['1', '2'] },
  { key: 'privacy', paragraphs: ['1', '2'], phoneAfter: '2' },
  { key: 'ip', paragraphs: ['1'] },
] as const;

/** Opciones del selector «type de propriété» (mismas claves que el formulario anterior). */
export const PROPERTY_TYPES = ['house', 'apartment', 'building', 'commercial', 'other'] as const;

/** Nombre de cada idioma en su propia lengua, para el pie de página. */
export const LANG_NAMES: Readonly<Record<Lang, string>> = {
  fr: 'Français',
  en: 'English',
  es: 'Español',
};
