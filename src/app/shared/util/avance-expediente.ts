/**
 * Dos avances distintos que no deben mezclarse:
 *
 * - Avance HASTA EL CONTRATO (contratación): del expediente nuevo a la firma.
 *   Llega al 100 % con el contrato firmado (`contratado`), nunca antes:
 *   `adjudicado` es oferta elegida con el contrato aún por firmar.
 * - Avance de OBRA: sale de los reportes diarios (`seguimiento_obra.porcentaje_avance`).
 *   Un contrato firmado puede tener la obra al 0 %.
 *
 * Antes `adjudicado` y `contratado` contaban como 100 % y la pantalla del
 * cliente enseñaba «100 %» con la obra sin empezar.
 */
const AVANCE_CONTRATACION: Record<string, number> = {
  nuevo:         20,
  en_estimacion: 40,
  estimado:      60,
  en_oferta:     80,
  adjudicado:    90,
  contratado:    100,
  cancelado:     0,
  archivado:     0,
};

export function avanceContratacion(estado: string): number {
  return AVANCE_CONTRATACION[estado] ?? 0;
}

/**
 * Expediente finalizado: ya no queda trabajo. Cancelado, archivado, o con
 * contrato firmado y todos sus contratos vigentes completados (obra cerrada).
 * Un expediente `contratado` con la obra en curso o sin empezar NO lo está.
 */
export function expedienteFinalizado(estado: string, contratos: readonly { estado: string }[]): boolean {
  if (estado === 'cancelado' || estado === 'archivado') return true;
  if (estado !== 'contratado') return false;
  const vigentes = contratos.filter(c => c.estado !== 'cancelado' && c.estado !== 'archivado');
  return vigentes.length > 0 && vigentes.every(c => c.estado === 'completado');
}

/**
 * Fase de una obra, a partir del contrato y de su seguimiento. Es el único
 * criterio que usan los contadores de los dashboards y los filtros de las
 * listas de seguimiento: el número que se ve es el número de filas que abre.
 *
 * - no_iniciada: contrato firmado, sin primer reporte.
 * - en_curso:    en ejecución y la obra avanza (no en pausa ni al 100 %).
 * - pausada:     en ejecución con la obra en pausa (no cuenta como «en curso»).
 * - por_cerrar:  la obra llegó al 100 % y el contrato sigue abierto.
 * - completada:  contrato completado.
 * - cancelada:   contrato cancelado.
 */
export type FaseObra = 'no_iniciada' | 'en_curso' | 'pausada' | 'por_cerrar' | 'completada' | 'cancelada';

export const FASES_OBRA: readonly FaseObra[] = ['no_iniciada', 'en_curso', 'pausada', 'por_cerrar', 'completada', 'cancelada'];

export function faseObra(contrato: string, obra: string | null | undefined): FaseObra | null {
  switch (contrato) {
    case 'cancelado':  return 'cancelada';
    case 'completado': return 'completada';
    case 'firmado':    return 'no_iniciada';
    case 'en_ejecucion':
      if (obra === 'pausado')     return 'pausada';
      if (obra === 'completado')  return 'por_cerrar';
      if (obra === 'no_iniciado') return 'no_iniciada';
      return 'en_curso';
    default:           return null;   // generado / archivado: aún no hay obra
  }
}

/** Valores antiguos de ?estado= (estado del contrato) → fase de obra. */
export function faseDesdeParam(v: string | null): FaseObra | null {
  if (!v) return null;
  if ((FASES_OBRA as readonly string[]).includes(v)) return v as FaseObra;
  return ({ firmado: 'no_iniciada', en_ejecucion: 'en_curso', completado: 'completada', cancelado: 'cancelada' } as Record<string, FaseObra>)[v] ?? null;
}
