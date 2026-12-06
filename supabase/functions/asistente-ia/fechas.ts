/**
 * Fechas legibles para el modelo. Lo que el modelo lee, lo repite: si recibe
 * «2026-11-30» o «2026-12-06T02:07:21+00:00», escribe eso en la respuesta.
 *
 * - Fecha sola (columnas `date`): «30 de noviembre de 2026» en el idioma pedido.
 * - Instante con zona (columnas `timestamptz`): fecha y hora de Montreal. Cortar
 *   el texto UTC daba el día siguiente para todo lo ocurrido después de las
 *   19–20 h en Montreal.
 *
 * Las entradas de las herramientas siguen en AAAA-MM-DD (lo dice su esquema).
 */

const ZONA = 'America/Montreal';
const LOCALES: Record<string, string> = { es: 'es-CA', en: 'en-CA', fr: 'fr-CA' };

const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;
const RE_INSTANTE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}(?::?\d{2})?)$/;

function locale(lang: string): string {
  return LOCALES[lang] ?? 'fr-CA';
}

/** Fecha AAAA-MM-DD o instante ISO con zona → texto legible. Cualquier otro valor se devuelve igual. */
export function fechaLegible(valor: string, lang: string): string {
  if (RE_FECHA.test(valor)) {
    const [y, m, d] = valor.split('-').map(Number);
    return new Intl.DateTimeFormat(locale(lang), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
      .format(Date.UTC(y, m - 1, d));
  }
  const m = RE_INSTANTE.exec(valor);
  if (m) {
    const t = Date.parse(isoNormalizado(m));
    if (!Number.isNaN(t)) {
      return new Intl.DateTimeFormat(locale(lang), {
        day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: ZONA,
      }).format(t);
    }
  }
  return valor;
}

/** Solo el día (en hora de Montreal si es un instante): para «Firmado el …». */
export function diaLegible(valor: string, lang: string): string {
  const m = RE_INSTANTE.exec(valor);
  if (!m) return fechaLegible(valor, lang);
  const t = Date.parse(isoNormalizado(m));
  if (Number.isNaN(t)) return valor;
  // en-CA da AAAA-MM-DD: el día civil en Montreal.
  const dia = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: ZONA }).format(t);
  return fechaLegible(dia, lang);
}

/** Postgres puede dar «+00» o «+0000»: Date.parse necesita «+00:00». */
function isoNormalizado(m: RegExpExecArray): string {
  let zona = m[3];
  if (/^[+-]\d{2}$/.test(zona)) zona += ':00';
  else if (/^[+-]\d{4}$/.test(zona)) zona = `${zona.slice(0, 3)}:${zona.slice(3)}`;
  return `${m[1]}T${m[2]}${zona}`;
}

/**
 * `seguimiento_obra.fecha_inicio_real` se guarda con la hora LOCAL marcada como
 * UTC (el trigger de 20260611_seguimiento_obra hace `fecha::timestamptz +
 * hora_inicio` con la sesión en UTC): las 07:00 de Montreal quedan como 07:00Z.
 * Convertirla a hora de Montreal daría las 02:00. Se pasa solo el día, que sí es
 * el local, hasta que se corrija el dato en la base.
 */
export function diaInicioReal(valor: string | null | undefined): string | null {
  return valor ? String(valor).slice(0, 10) : null;
}

/** Recorre el resultado de una herramienta y pone todas sus fechas en formato legible. */
export function fechasLegibles<T>(valor: T, lang: string): T {
  if (typeof valor === 'string') return fechaLegible(valor, lang) as T;
  if (Array.isArray(valor)) return valor.map((v) => fechasLegibles(v, lang)) as T;
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, fechasLegibles(v, lang)])) as T;
  }
  return valor;
}
