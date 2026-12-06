import { avanceContratacion, expedienteFinalizado, faseDesdeParam, faseObra } from './avance-expediente';

describe('avance-expediente', () => {
  describe('avanceContratacion', () => {
    it('no llega al 100 % hasta que el contrato está firmado', () => {
      expect(avanceContratacion('adjudicado')).toBe(90);   // EXP-4346: oferta aceptada, contrato sin firmar
      expect(avanceContratacion('contratado')).toBe(100);
    });

    it('devuelve 0 para estados desconocidos', () => {
      expect(avanceContratacion('otro')).toBe(0);
    });
  });

  describe('expedienteFinalizado', () => {
    it('un contrato firmado con la obra sin empezar NO está finalizado (EXP-4753)', () => {
      expect(expedienteFinalizado('contratado', [{ estado: 'firmado' }])).toBeFalse();
    });

    it('está finalizado cuando todos los contratos vigentes están completados', () => {
      expect(expedienteFinalizado('contratado', [{ estado: 'completado' }, { estado: 'cancelado' }])).toBeTrue();
    });

    it('sin contratos vigentes no se da por finalizado', () => {
      expect(expedienteFinalizado('contratado', [{ estado: 'cancelado' }])).toBeFalse();
    });

    it('cancelado y archivado cuentan como finalizados', () => {
      expect(expedienteFinalizado('cancelado', [])).toBeTrue();
      expect(expedienteFinalizado('archivado', [])).toBeTrue();
    });
  });

  describe('faseObra', () => {
    it('clasifica cada combinación contrato / seguimiento', () => {
      expect(faseObra('firmado', 'no_iniciado')).toBe('no_iniciada');
      expect(faseObra('en_ejecucion', 'no_iniciado')).toBe('no_iniciada');
      expect(faseObra('en_ejecucion', 'en_progreso')).toBe('en_curso');
      expect(faseObra('en_ejecucion', null)).toBe('en_curso');
      expect(faseObra('en_ejecucion', 'pausado')).toBe('pausada');
      expect(faseObra('en_ejecucion', 'completado')).toBe('por_cerrar');   // EXP-8405
      expect(faseObra('completado', 'completado')).toBe('completada');
      expect(faseObra('cancelado', 'en_progreso')).toBe('cancelada');
    });

    it('un contrato sin firmar todavía no tiene obra', () => {
      expect(faseObra('generado', null)).toBeNull();
      expect(faseObra('archivado', 'no_iniciado')).toBeNull();
    });
  });

  describe('faseDesdeParam', () => {
    it('acepta las fases actuales', () => {
      expect(faseDesdeParam('por_cerrar')).toBe('por_cerrar');
    });

    it('traduce los enlaces antiguos (estado del contrato) a fases', () => {
      expect(faseDesdeParam('firmado')).toBe('no_iniciada');
      expect(faseDesdeParam('en_ejecucion')).toBe('en_curso');
      expect(faseDesdeParam('completado')).toBe('completada');
      expect(faseDesdeParam('cancelado')).toBe('cancelada');
    });

    it('ignora valores vacíos o desconocidos', () => {
      expect(faseDesdeParam(null)).toBeNull();
      expect(faseDesdeParam('todos')).toBeNull();
    });
  });
});
