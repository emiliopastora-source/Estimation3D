export const BUCKET = 'archivos';

export interface ArchivoRow {
  id: string;
  nombre_archivo: string;
  url_storage: string;
  mime_type: string;
  tamano_bytes: number;
  subido_por?: string;
  /** Documento de oferta que es el contrato del constructor con el cliente (uno por oferta). */
  es_contrato?: boolean;
}

/** El contrato primero; el resto conserva su orden. */
export function contratoPrimero<T extends { es_contrato?: boolean }>(docs: T[]): T[] {
  return [...docs.filter(d => d.es_contrato), ...docs.filter(d => !d.es_contrato)];
}
