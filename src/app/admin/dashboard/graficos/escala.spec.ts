import { escala } from './escala';

describe('escala', () => {
  it('números redondos hasta cubrir el máximo', () => {
    expect(escala(9, true)).toEqual([0, 5, 10]);
    expect(escala(10, true)).toEqual([0, 5, 10]);
    expect(escala(151_000)).toEqual([0, 100_000, 200_000]);
    expect(escala(2_350)).toEqual([0, 1_000, 2_000, 3_000]);
  });

  it('los recuentos no se parten en fracciones', () => {
    expect(escala(1, true)).toEqual([0, 1]);
    expect(escala(3, true)).toEqual([0, 1, 2, 3]);
  });

  it('sin datos solo queda la línea de base', () => {
    expect(escala(0)).toEqual([0]);
    expect(escala(0, true)).toEqual([0]);
  });
});
