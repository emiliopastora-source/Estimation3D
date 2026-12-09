import { Injectable, inject } from '@angular/core';
import { OfertaConConstructor, OfertaDashboard, OfertaDetalle, OfertaForm, OfertaRow, ArchivoRow, contratoPrimero } from '../models';
import {
  OfertaRepository,
  ArchivoRepository,
  PerfilRepository,
  EstimacionRepository,
} from '../data';
import { matterportThumbFromTour } from '../shared/util/matterport';
import { ContratoService } from './contrato.service';

@Injectable({ providedIn: 'root' })
export class OfertaService {
  private ofertaRepo      = inject(OfertaRepository);
  private archivoRepo     = inject(ArchivoRepository);
  private perfilRepo      = inject(PerfilRepository);
  private estimacionRepo  = inject(EstimacionRepository);
  private contratoService = inject(ContratoService);

  /**
   * `incluirEliminadas` sólo lo activan las pantallas de administración. Para
   * cliente y constructor una oferta dada de baja no existe.
   */
  async getOfertasDeExpediente(
    expedienteId: string,
    incluirEliminadas = false,
  ): Promise<OfertaConConstructor[]> {
    const ofertas = await this.ofertaRepo.findByExpedienteId(expedienteId, incluirEliminadas);
    if (!ofertas.length) return [];

    const constructorIds = [...new Set(ofertas.map(o => o.constructor_id))];
    const ofertaIds      = ofertas.map(o => o.id);

    const [perfiles, archivos] = await Promise.all([
      this.perfilRepo.findByIdsWithContact(constructorIds),
      this.archivoRepo.findByOfertaIds(ofertaIds),
    ]);

    return ofertas.map(o => {
      const perfil        = perfiles.find(p => p.id === o.constructor_id);
      const archivosOferta = archivos.filter(a => a.oferta_id === o.id);
      return {
        id:                o.id,
        constructor_id:    o.constructor_id,
        precio:            o.precio,
        plazo_semanas_min: o.plazo_semanas_min,
        plazo_semanas_max: o.plazo_semanas_max,
        garantia_anos:     o.garantia_anos ?? null,
        fecha_inicio:      o.fecha_inicio  ?? '',
        descripcion:       o.descripcion,
        estado:            o.estado,
        eliminada_en:      o.eliminada_en ?? null,
        servicio_ids:      o.servicio_ids ?? [],
        constructor_nombre:   perfil ? `${perfil.nombre} ${perfil.apellido}`.trim() || '—' : '—',
        constructor_telefono: perfil?.telefono ?? '—',
        constructor_email:    perfil?.email    ?? '—',
        // El contrato del constructor (`es_contrato`) va primero.
        documentos: contratoPrimero(archivosOferta.filter(a => a.tipo === 'documento')) as ArchivoRow[],
        videos:     archivosOferta.filter(a => a.tipo === 'video')     as ArchivoRow[],
      } as OfertaConConstructor;
    });
  }

  async getExpedienteIdsConOferta(constructorId: string): Promise<Set<string>> {
    const ids = await this.ofertaRepo.findExpedienteIdsByConstructorId(constructorId);
    return new Set(ids);
  }

  async getOfertaPorExpediente(
    expedienteId:  string,
    constructorId: string,
  ): Promise<(OfertaForm & { id: string }) | null> {
    const data = await this.ofertaRepo.findByExpedienteIdAndConstructorId(expedienteId, constructorId);
    if (!data) return null;
    return {
      id:                data.id,
      precio:            data.precio,
      plazo_semanas_min: data.plazo_semanas_min,
      plazo_semanas_max: data.plazo_semanas_max,
      garantia_anos:     data.garantia_anos ?? null,
      fecha_inicio:      data.fecha_inicio  ?? '',
      descripcion:       data.descripcion,
      servicio_ids:      data.servicio_ids ?? [],
    };
  }

  /**
   * Actualiza los datos de la oferta y, si se envía uno nuevo, reemplaza el
   * vídeo. Los documentos NO se tocan aquí: son varios por oferta y se añaden
   * con `agregarDocumentos` o se borran uno a uno.
   */
  async actualizar(
    ofertaId:      string,
    constructorId: string,
    form:          OfertaForm,
    videoFile:     File | null,
  ): Promise<void> {
    await this.ofertaRepo.update(ofertaId, form);
    if (!videoFile) return;

    // El vídeo sí es único por oferta: se sustituye el anterior.
    const existente = await this.archivoRepo.findByOfertaIdAndTipo(ofertaId, 'video');
    if (existente) {
      await this.archivoRepo.removeFromStorage([existente.url_storage]);
      await this.archivoRepo.deleteById(existente.id);
    }
    await this.subirArchivoOferta(ofertaId, constructorId, videoFile, 'video');
  }

  /** Sube un archivo al storage y lo registra; si el registro falla, deshace la subida. */
  private async subirArchivoOferta(
    ofertaId:      string,
    constructorId: string,
    file:          File,
    tipo:          'documento' | 'video',
    sufijo         = '',
  ): Promise<void> {
    const path = `ofertas/${ofertaId}/${tipo}/${Date.now()}${sufijo}_${file.name}`;
    await this.archivoRepo.uploadToStorage(path, file);
    try {
      await this.archivoRepo.insert({
        tipo,
        nombre_archivo: file.name,
        url_storage:    path,
        mime_type:      file.type || 'application/octet-stream',
        tamano_bytes:   file.size,
        subido_por:     constructorId,
        oferta_id:      ofertaId,
      });
    } catch (err) {
      // Rollback silencioso: el error que tiene que subir es el del insert, no
      // el de la limpieza. Si la limpieza falla queda registrado en consola.
      await this.archivoRepo.tryRemoveFromStorage([path]);
      throw err;
    }
  }

  /**
   * Sube el contrato del constructor y, si la oferta ya tenía uno, lo sustituye.
   *
   * La base admite un solo contrato por oferta (índice único parcial) y el
   * constructor no tiene UPDATE sobre `archivo`, así que el cambio es borrar la
   * fila anterior e insertar la nueva. El fichero anterior solo se quita del
   * storage cuando la nueva fila ya está: si el insert falla, se restaura la
   * fila anterior y la oferta no se queda sin contrato.
   */
  async guardarContrato(ofertaId: string, constructorId: string, file: File): Promise<void> {
    const anterior = await this.archivoRepo.findContratoByOfertaId(ofertaId);
    const path = `ofertas/${ofertaId}/contrato/${Date.now()}_${file.name}`;
    await this.archivoRepo.uploadToStorage(path, file);
    try {
      if (anterior) await this.archivoRepo.deleteById(anterior.id);
      try {
        await this.archivoRepo.insert({
          tipo:           'documento',
          nombre_archivo: file.name,
          url_storage:    path,
          mime_type:      file.type || 'application/pdf',
          tamano_bytes:   file.size,
          subido_por:     constructorId,
          oferta_id:      ofertaId,
          es_contrato:    true,
        });
      } catch (err) {
        if (anterior) {
          const { id: _id, ...fila } = anterior;
          await this.archivoRepo.insert(fila).catch(e =>
            console.error('[Oferta] no se pudo restaurar el contrato anterior:', e));
        }
        throw err;
      }
    } catch (err) {
      await this.archivoRepo.tryRemoveFromStorage([path]);
      throw err;
    }
    if (anterior) await this.archivoRepo.tryRemoveFromStorage([anterior.url_storage]);
  }

  /**
   * Añade documentos conservando los existentes: una oferta admite varios
   * (la tabla `archivo` no tiene restricción única por oferta_id + tipo).
   */
  async agregarDocumentos(ofertaId: string, constructorId: string, files: File[]): Promise<void> {
    for (const [i, file] of files.entries()) {
      // El índice evita colisiones entre archivos homónimos subidos en el mismo ms.
      await this.subirArchivoOferta(ofertaId, constructorId, file, 'documento', `_${i}`);
    }
  }

  async getOferta(ofertaId: string): Promise<OfertaDetalle> {
    const data = await this.ofertaRepo.findById(ofertaId);

    const exp  = data.expediente;
    const loc  = Array.isArray(exp?.localizacion) ? exp!.localizacion : exp?.localizacion ?? null;
    const expedienteId = data.expediente_id;

    const estimacion = await this.estimacionRepo.findByExpedienteId(expedienteId);

    return {
      id:                    data.id,
      expediente_id:         expedienteId,
      servicio_ids:          data.servicio_ids ?? [],
      precio:                data.precio,
      plazo_semanas_min:     data.plazo_semanas_min,
      plazo_semanas_max:     data.plazo_semanas_max,
      garantia_anos:         data.garantia_anos   ?? null,
      fecha_inicio:          data.fecha_inicio    ?? '',
      descripcion:           data.descripcion,
      estado:                data.estado,
      creado_en:             data.creado_en,
      expediente_numero:     exp?.numero                   ?? '—',
      servicio_nombre:       exp?.servicio?.nombre_es      ?? '—',
      servicio_nombre_en:    exp?.servicio?.nombre_en      ?? exp?.servicio?.nombre_es ?? '—',
      servicio_nombre_fr:    exp?.servicio?.nombre_fr      ?? exp?.servicio?.nombre_es ?? '—',
      direccion:             (loc as any)?.direccion  ?? '—',
      referencia:            (loc as any)?.referencia ?? '',
      provincia:             (loc as any)?.provincia  ?? '—',
      canton:                (loc as any)?.canton     ?? '—',
      distrito:              (loc as any)?.distrito   ?? '—',
      fecha_visita:          exp?.fecha_visita               ?? '',
      fecha_visita_real:     estimacion?.fecha_visita_real   ?? '',
      descripcion_problemas: estimacion?.descripcion_problemas ?? '',
      url_tour:              estimacion?.url_tour             ?? null,
    };
  }

  async getMisOfertasDashboard(constructorId: string): Promise<OfertaDashboard[]> {
    const rows = await this.ofertaRepo.findByConstructorIdConExpediente(constructorId);
    return rows.map(o => {
      const exp = o.expediente;
      const loc = Array.isArray(exp?.localizacion) ? exp!.localizacion : exp?.localizacion ?? null;
      return {
        id:                o.id,
        precio:            o.precio,
        fecha_inicio:      o.fecha_inicio      ?? '',
        plazo_semanas_min: o.plazo_semanas_min,
        plazo_semanas_max: o.plazo_semanas_max,
        estado:            o.estado,
        creado_en:         o.creado_en,
        expediente_id:     (exp as any)?.id     ?? '',
        expediente_numero: exp?.numero           ?? '—',
        expediente_estado: (exp as any)?.estado  ?? '',
        servicio_nombre:   exp?.servicio?.nombre_es ?? '—',
        servicio_nombre_en: exp?.servicio?.nombre_en ?? exp?.servicio?.nombre_es ?? '—',
        servicio_nombre_fr: exp?.servicio?.nombre_fr ?? exp?.servicio?.nombre_es ?? '—',
        direccion:         (loc as any)?.direccion  ?? '—',
        referencia:        (loc as any)?.referencia ?? '',
        provincia:         (loc as any)?.provincia  ?? '—',
        canton:            (loc as any)?.canton     ?? '—',
        distrito:          (loc as any)?.distrito   ?? '—',
      } as OfertaDashboard;
    });
  }

  async getMisOfertas(constructorId: string): Promise<OfertaRow[]> {
    const rows = await this.ofertaRepo.findByConstructorIdConExpediente(constructorId);
    if (!rows.length) return [];

    // Miniatura del tour 3D (Matterport) por expediente de cada oferta.
    const expedienteIds = [...new Set(rows.map(o => o.expediente_id).filter(Boolean))];
    const estimaciones  = await this.estimacionRepo.findFechasByExpedienteIds(expedienteIds);
    const fotoPorExpediente = new Map<string, string>();
    for (const est of estimaciones) {
      const thumb = matterportThumbFromTour(est.url_tour);
      if (thumb) fotoPorExpediente.set(est.expediente_id, thumb);
    }

    return rows.map(o => {
      const exp = o.expediente;
      const loc = Array.isArray(exp?.localizacion) ? exp!.localizacion : exp?.localizacion ?? null;
      return {
        id:                o.id,
        precio:            o.precio,
        fecha_inicio:      o.fecha_inicio      ?? '',
        plazo_semanas_min: o.plazo_semanas_min,
        plazo_semanas_max: o.plazo_semanas_max,
        estado:            o.estado,
        creado_en:         o.creado_en ?? '',
        expediente_numero:  exp?.numero                   ?? '—',
        servicio_nombre:    exp?.servicio?.nombre_es      ?? '—',
        servicio_nombre_en: exp?.servicio?.nombre_en      ?? exp?.servicio?.nombre_es ?? '—',
        servicio_nombre_fr: exp?.servicio?.nombre_fr      ?? exp?.servicio?.nombre_es ?? '—',
        direccion:         (loc as any)?.direccion  ?? '—',
        referencia:        (loc as any)?.referencia ?? '',
        provincia:         (loc as any)?.provincia  ?? '—',
        canton:            (loc as any)?.canton     ?? '—',
        distrito:          (loc as any)?.distrito   ?? '—',
        foto:              fotoPorExpediente.get(o.expediente_id) ?? null,
      } as OfertaRow;
    });
  }

  /**
   * Crea la oferta y sube sus archivos: el contrato primero, porque es el
   * obligatorio para el constructor. Devuelve el id de la oferta.
   * `contratoFile` es null solo desde administración, que aún no lo pide.
   *
   * Si falla una subida, la oferta ya existe: quien llama puede recargarla
   * con `getOfertaPorExpediente` y seguir en modo edición.
   */
  async enviar(
    expedienteId:    string,
    constructorId:   string,
    form:            OfertaForm,
    contratoFile:    File | null,
    documentoFiles:  File[],
    videoFile:       File | null,
  ): Promise<string> {
    const ofertaId = await this.ofertaRepo.insert({
      expediente_id:     expedienteId,
      constructor_id:    constructorId,
      precio:            form.precio!,
      plazo_semanas_min: form.plazo_semanas_min,
      plazo_semanas_max: form.plazo_semanas_max,
      garantia_anos:     form.garantia_anos ?? null,
      fecha_inicio:      form.fecha_inicio  || null,
      descripcion:       form.descripcion,
      estado:            'pendiente',
      servicio_ids:      form.servicio_ids ?? [],
    });

    // Antes de los archivos: si una subida falla, la oferta ya existe y el
    // expediente debe constar en oferta igualmente.
    await this.ofertaRepo.updateEstadoExpedienteEnOferta(expedienteId);

    if (contratoFile) await this.guardarContrato(ofertaId, constructorId, contratoFile);
    if (documentoFiles.length) {
      await this.agregarDocumentos(ofertaId, constructorId, documentoFiles);
    }
    if (videoFile) {
      await this.subirArchivoOferta(ofertaId, constructorId, videoFile, 'video');
    }
    return ofertaId;
  }

  /**
   * Baja lógica. Antes esto borraba los ficheros del storage y las filas de
   * `archivo` antes de lanzar el RPC, que a su vez hacía DELETE físico: la
   * oferta se perdía entera y sin rastro. Ahora no se toca nada de eso —los
   * documentos son justo lo que hace falta para restaurarla— y el RPC se limita
   * a marcarla y dejar constancia en `oferta_auditoria`.
   */
  /** Si la oferta estaba aceptada, el RPC borra su contrato sin firmar: su PDF sobra. */
  async eliminarOferta(ofertaId: string, expedienteId: string): Promise<void> {
    await this.ofertaRepo.eliminarConCascada(ofertaId, expedienteId);
    await this.contratoService.limpiarPdfsBorrados(expedienteId);
  }

  /** Deshace la baja. Falla si el constructor ya tiene otra oferta activa. */
  async restaurarOferta(ofertaId: string, expedienteId: string): Promise<void> {
    await this.ofertaRepo.restaurar(ofertaId, expedienteId);
  }

  // ── Reparto en bloque ───────────────────────────────────────────────────────

  /** Rechaza las indicadas, sin tocar el resto. */
  async rechazarSeleccion(expedienteId: string, ofertaIds: string[]): Promise<number> {
    return this.ofertaRepo.rechazarVarias(expedienteId, ofertaIds);
  }

  /** Devuelve a 'pendiente' las rechazadas indicadas. */
  async reactivarSeleccion(expedienteId: string, ofertaIds: string[]): Promise<number> {
    return this.ofertaRepo.reactivarVarias(expedienteId, ofertaIds);
  }
}
