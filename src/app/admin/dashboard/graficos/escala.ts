/**
 * Marcas de un eje que empieza en cero: dos o tres divisiones en números
 * redondos, la última por encima del máximo. Solo `[0]` si no hay nada que medir.
 */
export function escala(max: number, enteros = false): number[] {
  if (max <= 0) return [0];
  const base     = max / 3;
  const potencia = 10 ** Math.floor(Math.log10(base));
  const paso     = [1, 2, 5, 10].map(f => f * potencia).find(p => p >= base * 0.999)!;
  const division = enteros ? Math.max(1, Math.ceil(paso)) : paso;
  return Array.from({ length: Math.ceil(max / division) + 1 }, (_, i) => i * division);
}
