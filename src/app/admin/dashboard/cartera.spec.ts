import {
  Cartera, ContratoCartera, ContratoPropio, ExpedienteCartera, OfertaCartera, Situacion,
  clasificarCartera, proximaAccion, valorDe,
} from './cartera';

const AHORA = new Date('2026-12-16T17:00:00Z');   // mediodía en Montreal
const hace  = (horas: number) => new Date(AHORA.getTime() - horas * 3_600_000).toISOString();

const oferta = (o: Partial<OfertaCartera> = {}): OfertaCartera => ({
  id: 'o1', estado: 'pendiente', precio: 1000, servicios: 1, desde: hace(1), creado_en: hace(1), fecha_inicio: '2027-01-10',
  constructor_id: 'k1', constructor_nombre: 'Bâtir inc.', constructor_rbq: '1234-5678-01',
  contrato_propio: null, eliminada: false, ...o,
});

const propio = (verificado = false): ContratoPropio => ({ archivo_id: 'a1', nombre: 'contrat.pdf', ruta: 'ofertas/o1/contrat.pdf', verificado });

const contrato = (c: Partial<ContratoCartera> = {}): ContratoCartera => ({
  id: 'c1', oferta_id: 'o1', estado: 'generado', precio: 1000, tiene_pdf: true,
  generado_en: hace(1), firmado_en: null, obra: null, ...c,
});

const expediente = (e: Partial<ExpedienteCartera> = {}): ExpedienteCartera => ({
  id: 'e1', numero: 'EXP-1', estado: 'en_estimacion', fecha_visita: '2026-12-20T14:00:00+00:00',
  creado_en: hace(24), actualizado_en: hace(24),
  cliente: { id: 'u1', nombre: 'Ana Roy', telefono: null, email: 'ana@example.com' },
  estimador: { id: 't1', nombre: 'Luc' }, estimacion: null, ofertas: [], contratos: [], ...e,
});

const obra = (o: Partial<NonNullable<ContratoCartera['obra']>> = {}) =>
  ({ estado: 'en_progreso', avance: 40, inicio_confirmado: null, actualizado_en: hace(5), ...o });

const situaciones = (c: Cartera): Situacion[] => c.excepciones.filter(x => x.casos.length).map(x => x.situacion);
const clasificar  = (...e: ExpedienteCartera[]) => clasificarCartera(e, AHORA);
const motivos     = (c: Cartera, s: Situacion) => c.excepciones.find(x => x.situacion === s)!.casos[0]?.motivos.map(m => m.codigo);

describe('cartera', () => {
  describe('documentación por verificar', () => {
    it('contrato propio del constructor en una oferta pendiente o en un contrato sin firmar', () => {
      const enOferta = clasificar(expediente({ estado: 'en_oferta', ofertas: [oferta({ contrato_propio: propio() })] }));
      expect(motivos(enOferta, 'documentacion')).toEqual(['contrato_constructor']);

      const adjudicado = clasificar(expediente({
        estado: 'adjudicado', ofertas: [oferta({ estado: 'aceptada', contrato_propio: propio() })],
        contratos: [contrato({ tiene_pdf: false })],
      }));
      expect(motivos(adjudicado, 'documentacion')).toEqual(['contrato_constructor']);   // ese es el PDF: no falta otro
    });

    it('deja de salir al marcarlo como verificado, y no pasa a «sin PDF»', () => {
      const enOferta = clasificar(expediente({ estado: 'en_oferta', ofertas: [oferta({ contrato_propio: propio(true) })] }));
      expect(situaciones(enOferta)).toEqual([]);
      expect(enOferta.normales.length).toBe(1);

      const adjudicado = clasificar(expediente({
        estado: 'adjudicado', ofertas: [oferta({ estado: 'aceptada', contrato_propio: propio(true) })],
        contratos: [contrato({ tiene_pdf: false })],
      }));
      expect(situaciones(adjudicado)).toEqual([]);
    });

    it('verificar el contrato no tapa la licencia RBQ que falta ni el contrato de otra oferta', () => {
      const c = clasificar(expediente({
        estado: 'en_oferta',
        ofertas: [oferta({ contrato_propio: propio(true), constructor_rbq: null }), oferta({ id: 'o2', contrato_propio: propio() })],
      }));
      expect(motivos(c, 'documentacion')).toEqual(['contrato_constructor', 'sin_rbq']);
    });

    it('deja de salir al firmarse el contrato', () => {
      const c = clasificar(expediente({
        estado: 'contratado', ofertas: [oferta({ estado: 'aceptada', contrato_propio: propio() })],
        contratos: [contrato({ estado: 'en_ejecucion', obra: obra() })],
      }));
      expect(situaciones(c)).toEqual([]);
    });

    it('constructor sin licencia RBQ, una sola vez aunque tenga varios contratos', () => {
      const c = clasificar(expediente({
        estado: 'adjudicado',
        ofertas: [oferta({ estado: 'aceptada', constructor_rbq: null }), oferta({ id: 'o2', estado: 'aceptada', constructor_rbq: ' ' })],
        contratos: [contrato(), contrato({ id: 'c2', oferta_id: 'o2' })],
      }));
      expect(motivos(c, 'documentacion')).toEqual(['sin_rbq']);
    });

    it('contrato generado sin ningún PDF', () => {
      const c = clasificar(expediente({ estado: 'adjudicado', ofertas: [oferta({ estado: 'aceptada' })], contratos: [contrato({ tiene_pdf: false })] }));
      expect(motivos(c, 'documentacion')).toEqual(['sin_pdf']);
    });

    it('ignora las ofertas rechazadas y las eliminadas', () => {
      const c = clasificar(expediente({
        estado: 'en_oferta',
        ofertas: [
          oferta({ id: 'a', estado: 'rechazada', constructor_rbq: null, desde: hace(500) }),
          oferta({ id: 'b', eliminada: true, contrato_propio: propio(), desde: hace(500) }),
          oferta({ id: 'c' }),
        ],
      }));
      expect(situaciones(c)).toEqual([]);
    });
  });

  describe('contrato sin firma y fecha propuesta vencida', () => {
    const con = (fecha: string | null, estado = 'generado') => clasificar(expediente({
      estado: estado === 'generado' ? 'adjudicado' : 'contratado',
      ofertas: [oferta({ estado: 'aceptada', fecha_inicio: fecha })],
      contratos: [contrato({ estado, obra: estado === 'generado' ? null : obra() })],
    }));

    it('vence al día siguiente de la fecha propuesta, no ese mismo día', () => {
      expect(situaciones(con('2026-12-15'))).toEqual(['contrato_vencido']);
      expect(situaciones(con('2026-12-16'))).toEqual([]);
      expect(situaciones(con(null))).toEqual([]);
    });

    it('usa el día de Montreal, no el UTC', () => {
      const e = expediente({ estado: 'adjudicado', ofertas: [oferta({ estado: 'aceptada', fecha_inicio: '2026-12-16' })], contratos: [contrato()] });
      const noche = new Date('2026-12-17T03:30:00Z');   // 22:30 del 16 en Montreal
      expect(situaciones(clasificarCartera([e], noche))).toEqual([]);
    });

    it('no aplica a contratos firmados', () => {
      expect(situaciones(con('2026-12-01', 'en_ejecucion'))).toEqual([]);
    });
  });

  describe('oferta pendiente 72 horas', () => {
    it('salta justo a las 72 h', () => {
      const con = (h: number) => situaciones(clasificar(expediente({ estado: 'en_oferta', ofertas: [oferta({ desde: hace(h) })] })));
      expect(con(71.9)).toEqual([]);
      expect(con(72)).toEqual(['oferta_pendiente']);
    });

    it('agrupa las ofertas del expediente y cuenta los días de la más antigua', () => {
      const c = clasificar(expediente({
        estado: 'en_oferta',
        ofertas: [oferta({ desde: hace(24 * 5) }), oferta({ id: 'o2', desde: hace(24 * 9) }), oferta({ id: 'o3', desde: hace(1) })],
      }));
      const [caso] = c.excepciones.find(x => x.situacion === 'oferta_pendiente')!.casos;
      expect(caso.motivos[0]).toEqual(jasmine.objectContaining({ n: 2, dias: 9 }));
    });
  });

  describe('estimación retrasada', () => {
    const con = (fecha_visita: string, estado = 'en_estimacion') => situaciones(clasificar(expediente({ fecha_visita, estado })));

    it('más de 2 días después de la visita sin estimación publicada', () => {
      expect(con('2026-12-14T09:00:00+00:00')).toEqual([]);
      expect(con('2026-12-13T09:00:00+00:00')).toEqual(['estimacion_retrasada']);
      expect(con('2026-12-13T09:00:00+00:00', 'nuevo')).toEqual(['estimacion_retrasada']);
    });

    it('no aplica con la estimación publicada', () => {
      expect(con('2026-12-01T09:00:00+00:00', 'estimado')).toEqual([]);
    });
  });

  describe('parado o avanzando', () => {
    const firmado = (o: Partial<ExpedienteCartera>, fecha_inicio: string, confirmado: string | null = null) => expediente({
      estado: 'contratado', creado_en: hace(24 * 60), actualizado_en: hace(24 * 60),
      ofertas: [oferta({ estado: 'aceptada', desde: hace(24 * 60), fecha_inicio })],
      contratos: [contrato({
        estado: 'firmado', generado_en: hace(24 * 50), firmado_en: hace(24 * 49),
        obra: obra({ estado: 'no_iniciado', avance: 0, inicio_confirmado: confirmado, actualizado_en: hace(24 * 49) }),
      })], ...o,
    });

    it('un contrato firmado que nadie empieza no cuenta como «avanzando»', () => {
      const c = clasificar(firmado({}, '2026-11-01'));
      expect(situaciones(c)).toEqual(['parado']);
      expect(c.normales).toEqual([]);
      expect(c.excepciones.at(-1)!.casos[0].motivos[0]).toEqual(jasmine.objectContaining({ codigo: 'sin_movimiento', accion: 'primer_reporte' }));
    });

    it('esperando un inicio futuro, sí avanza; manda la fecha confirmada sobre la propuesta', () => {
      expect(situaciones(clasificar(firmado({}, '2027-01-15')))).toEqual([]);
      expect(situaciones(clasificar(firmado({}, '2026-11-01', '2027-01-15')))).toEqual([]);
    });

    it('una obra al 100 % con el contrato abierto espera a administración', () => {
      const c = clasificar(expediente({
        estado: 'contratado', ofertas: [oferta({ estado: 'aceptada' })],
        contratos: [contrato({ estado: 'en_ejecucion', obra: obra({ estado: 'completado', avance: 100 }) })],
      }));
      expect(motivos(c, 'parado')).toEqual(['espera_admin']);
    });

    it('no repite como parado lo que ya tiene otra causa', () => {
      const c = clasificar(expediente({
        estado: 'en_oferta', creado_en: hace(24 * 90), actualizado_en: hace(24 * 90), ofertas: [oferta({ desde: hace(24 * 90) })],
      }));
      expect(situaciones(c)).toEqual(['oferta_pendiente']);
    });
  });

  describe('volumen de negocio', () => {
    it('contratos activos antes que ofertas, y ofertas antes que la estimación', () => {
      const estimacion = { min: 1000, max: 2000, actualizado_en: hace(1) };
      expect(valorDe(expediente())).toBeNull();
      expect(valorDe(expediente({ estado: 'estimado', estimacion }))).toBe(1500);
      expect(valorDe(expediente({ estado: 'estimado', estimacion: { ...estimacion, max: null } }))).toBe(1000);
      expect(valorDe(expediente({ estado: 'en_oferta', estimacion, ofertas: [oferta({ precio: 1800 })] }))).toBe(1800);
      expect(valorDe(expediente({
        estado: 'adjudicado', estimacion, ofertas: [oferta({ estado: 'aceptada' })],
        contratos: [contrato({ precio: 900 }), contrato({ id: 'c2', precio: 600 }), contrato({ id: 'c3', precio: 5000, estado: 'cancelado' })],
      }))).toBe(1500);
    });

    it('no suma ofertas que compiten: la más baja entre las que cubren más servicios', () => {
      expect(valorDe(expediente({
        estado: 'en_oferta',
        ofertas: [oferta({ precio: 300, servicios: 1 }), oferta({ id: 'o2', precio: 2000, servicios: 2 }), oferta({ id: 'o3', precio: 1700, servicios: 2 })],
      }))).toBe(1700);
    });

    it('las etapas suman el total y los terminados quedan fuera', () => {
      const c = clasificar(
        expediente({ id: 'a' }),
        expediente({ id: 'b', estado: 'en_oferta', ofertas: [oferta({ precio: 500 })] }),
        expediente({ id: 'c', estado: 'contratado', ofertas: [oferta({ estado: 'aceptada' })], contratos: [contrato({ estado: 'en_ejecucion', precio: 700, obra: obra() })] }),
        expediente({ id: 'd', estado: 'contratado', contratos: [contrato({ estado: 'completado', precio: 9000 })] }),
      );
      expect(c.expedientes).toBe(3);
      expect(c.valor).toBe(1200);
      expect(c.valorFirmado).toBe(700);
      expect(c.etapas.reduce((s, e) => s + e.valor, 0)).toBe(c.valor);
      expect(c.etapas.reduce((s, e) => s + e.expedientes, 0)).toBe(c.expedientes);
      expect(c.etapas[0].sinValor).toBe(1);
      expect(c.terminados).toEqual({ expedientes: 1, valor: 9000 });
      expect(c.obras).toEqual({ porFase: { en_curso: 1 }, avanceMedio: 40 });
    });

    it('cada expediente vivo está en excepciones o en normales, nunca en los dos', () => {
      const c = clasificar(
        expediente({ id: 'a' }),
        // Dos excepciones a la vez: cuenta como un solo expediente.
        expediente({ id: 'b', estado: 'en_oferta', ofertas: [oferta({ contrato_propio: propio(), desde: hace(100) })] }),
      );
      expect(situaciones(c)).toEqual(['documentacion', 'oferta_pendiente']);
      expect(c.conExcepcion).toBe(1);
      expect(c.normales.map(n => n.id)).toEqual(['a']);
    });
  });

  it('la próxima acción sigue el orden del RPC resumen_expediente', () => {
    const e = expediente({
      estado: 'adjudicado',
      ofertas: [oferta({ estado: 'aceptada' }), oferta({ id: 'o2', estado: 'aceptada' })],
      contratos: [contrato({ id: 'c2', oferta_id: 'o2', estado: 'firmado', obra: obra({ estado: 'no_iniciado' }) }), contrato()],
    });
    expect(proximaAccion(e)).toEqual(jasmine.objectContaining({ codigo: 'firmar_contrato', rol: 'cliente', nombre: 'Ana Roy' }));
    expect(proximaAccion(expediente({ estimador: null })).codigo).toBe('tomar_expediente');
    expect(proximaAccion(expediente({ estado: 'en_oferta' })).codigo).toBe('esperar_ofertas');
  });

  describe('evolución por mes', () => {
    const mes = (c: Cartera, m: string) => c.mensual.find(x => x.mes === m)!;

    it('al menos seis meses, hasta el actual, con los vacíos a cero', () => {
      const c = clasificar(expediente({ creado_en: '2026-11-10T15:00:00Z' }));
      expect(c.mensual.map(m => m.mes)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12']);
      expect(mes(c, '2026-11').creados).toBe(1);
      expect(mes(c, '2026-12')).toEqual({ mes: '2026-12', creados: 0, ofertas: 0, firmados: 0, importe: 0 });
    });

    it('crece desde el primer expediente y se queda en doce', () => {
      expect(clasificar(expediente({ creado_en: '2026-03-10T15:00:00Z' })).mensual[0].mes).toBe('2026-03');
      const viejo = clasificar(expediente({ creado_en: '2024-01-10T15:00:00Z' }));
      expect(viejo.mensual.length).toBe(12);
      expect(viejo.mensual[0].mes).toBe('2026-01');
    });

    it('el mes es el de Montreal, no el de UTC', () => {
      const c = clasificar(expediente({ creado_en: '2026-12-01T03:00:00Z' }));   // 30 de noviembre, 22:00
      expect(mes(c, '2026-11').creados).toBe(1);
    });

    it('lo firmado cuadra con lo firmado vivo más lo terminado', () => {
      const c = clasificar(
        expediente({ id: 'a', estado: 'contratado', contratos: [contrato({ estado: 'firmado', precio: 700, firmado_en: '2026-10-05T15:00:00Z', obra: obra() })] }),
        expediente({ id: 'b', estado: 'contratado', contratos: [contrato({ estado: 'completado', precio: 300, firmado_en: '2026-10-20T15:00:00Z' })] }),
        expediente({ id: 'c', estado: 'adjudicado', contratos: [contrato({ precio: 9000 }), contrato({ id: 'c2', estado: 'cancelado', precio: 50, firmado_en: '2026-10-21T15:00:00Z' })] }),
      );
      expect(mes(c, '2026-10')).toEqual(jasmine.objectContaining({ firmados: 2, importe: 1000 }));
      expect(c.mensual.reduce((s, m) => s + m.importe, 0)).toBe(c.valorFirmado + c.terminados.valor);
    });

    it('no cuenta las ofertas eliminadas y sin expedientes no hay nada que dibujar', () => {
      const c = clasificar(expediente({ ofertas: [oferta(), oferta({ id: 'o2', eliminada: true })] }));
      expect(mes(c, '2026-12').ofertas).toBe(1);
      expect(clasificar().mensual).toEqual([]);
    });
  });
});
