import { Injectable, inject } from '@angular/core';
import { AuthSupabaseService } from '../services/auth-supabase.service';
import { ArchivoRow, BUCKET } from '../models';
import { TablesInsert, TipoArchivo } from '../types/supabase';

export type ArchivoConTipo = ArchivoRow & { tipo: string };
export type ArchivoConOferta = ArchivoConTipo & { oferta_id: string };

export type ArchivoInsertData = {
  tipo:           TipoArchivo;
  nombre_archivo: string;
  url_storage:    string;
  mime_type:      string;
  tamano_bytes:   number;
  subido_por:     string;
  oferta_id?:     string;
  expediente_id?: string;
  reporte_id?:    string;
  es_contrato?:   boolean;
};

@Injectable({ providedIn: 'root' })
export class ArchivoRepository {
  private auth = inject(AuthSupabaseService);
  private get db() { return this.auth.client; }

  // ── DB queries ──────────────────────────────────────────────────────────────

  async findByReporteId(reporteId: string): Promise<(ArchivoRow & { tipo: string })[]> {
    const { data, error } = await this.db
      .from('archivo')
      .select('id, nombre_archivo, url_storage, mime_type, tamano_bytes, subido_por, tipo')
      .eq('reporte_id', reporteId)
      .order('creado_en', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as (ArchivoRow & { tipo: string })[];
  }

  async findByReporteIds(reporteIds: string[]): Promise<(ArchivoRow & { tipo: string; reporte_id: string })[]> {
    if (!reporteIds.length) return [];
    const { data, error } = await this.db
      .from('archivo')
      .select('id, nombre_archivo, url_storage, mime_type, tamano_bytes, subido_por, tipo, reporte_id')
      .in('reporte_id', reporteIds)
      .order('creado_en', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as (ArchivoRow & { tipo: string; reporte_id: string })[];
  }

  async findByExpedienteId(expedienteId: string, tipo?: TipoArchivo): Promise<ArchivoRow[]> {
    const query = this.db
      .from('archivo')
      .select('id, nombre_archivo, url_storage, mime_type, tamano_bytes, subido_por')
      .eq('expediente_id', expedienteId)
      .order('creado_en', { ascending: false });
    const { data } = await (tipo ? query.eq('tipo', tipo) : query);
    return (data ?? []) as ArchivoRow[];
  }

  async findByOfertaIds(ofertaIds: string[]): Promise<ArchivoConOferta[]> {
    if (!ofertaIds.length) return [];
    const { data, error } = await this.db
      .from('archivo')
      .select('id, nombre_archivo, url_storage, mime_type, tamano_bytes, tipo, oferta_id, es_contrato')
      .in('oferta_id', ofertaIds)
      .order('creado_en', { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as ArchivoConOferta[];
  }

  async findByOfertaId(ofertaId: string): Promise<ArchivoConTipo[]> {
    const { data, error } = await this.db
      .from('archivo')
      .select('id, nombre_archivo, url_storage, mime_type, tamano_bytes, tipo, es_contrato')
      .eq('oferta_id', ofertaId)
      .order('creado_en', { ascending: false });
    // Antes se ignoraba `error` y un fallo devolvía []. Quien lo usa para
    // recoger rutas antes de borrar acababa creyendo que no había ficheros.
    if (error) throw new Error(error.message);
    return (data ?? []) as unknown as ArchivoConTipo[];
  }

  async findByOfertaIdAndTipo(ofertaId: string, tipo: TipoArchivo): Promise<{ id: string; url_storage: string } | null> {
    const { data, error } = await this.db
      .from('archivo')
      .select('id, url_storage')
      .eq('oferta_id', ofertaId)
      .eq('tipo', tipo)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as { id: string; url_storage: string } | null;
  }

  /** El contrato del constructor en su oferta, con lo necesario para restaurarlo. */
  async findContratoByOfertaId(ofertaId: string): Promise<ArchivoInsertData & { id: string } | null> {
    const { data, error } = await this.db
      .from('archivo')
      .select('id, tipo, nombre_archivo, url_storage, mime_type, tamano_bytes, subido_por, oferta_id, es_contrato')
      .eq('oferta_id', ofertaId)
      .eq('es_contrato', true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data as (ArchivoInsertData & { id: string }) | null;
  }

  async insert(data: ArchivoInsertData): Promise<void> {
    const { error } = await this.db.from('archivo').insert(data as TablesInsert<'archivo'>);
    if (error) throw new Error(error.message);
  }

  async deleteById(id: string): Promise<void> {
    const { error } = await this.db.from('archivo').delete().eq('id', id);
    if (error) throw new Error(error.message);
  }

  async deleteByExpedienteId(expedienteId: string): Promise<void> {
    const { error } = await this.db.from('archivo').delete().eq('expediente_id', expedienteId);
    if (error) throw new Error(error.message);
  }

  async deleteByOfertaId(ofertaId: string): Promise<void> {
    const { error } = await this.db.from('archivo').delete().eq('oferta_id', ofertaId);
    if (error) throw new Error(error.message);
  }

  async deleteByReporteId(reporteId: string): Promise<void> {
    const { error } = await this.db.from('archivo').delete().eq('reporte_id', reporteId);
    if (error) throw new Error(error.message);
  }

  // ── Verificación del contrato del constructor (solo administradores, RLS) ───

  /** Marcar dos veces no falla ni cambia quién lo verificó primero. */
  async marcarVerificado(archivoId: string): Promise<void> {
    const { error } = await this.db.from('archivo_verificacion')
      .upsert({ archivo_id: archivoId }, { onConflict: 'archivo_id', ignoreDuplicates: true });
    if (error) throw new Error(error.message);
  }

  async quitarVerificacion(archivoId: string): Promise<void> {
    const { error } = await this.db.from('archivo_verificacion').delete().eq('archivo_id', archivoId);
    if (error) throw new Error(error.message);
  }

  // ── Storage operations ──────────────────────────────────────────────────────

  async uploadToStorage(path: string, file: File): Promise<void> {
    const { error } = await this.db.storage
      .from(BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false });
    if (error) throw new Error(error.message);
  }

  /**
   * `remove()` de supabase-js no lanza: devuelve `{ data, error }`. Antes no se
   * miraba `error`, así que un borrado denegado por RLS pasaba en silencio y la
   * fila de `archivo` se borraba igual — de ahí las carpetas huérfanas en el
   * bucket. Ahora falla ruidosamente y el llamante decide.
   */
  async removeFromStorage(paths: string[]): Promise<void> {
    if (!paths.length) return;
    const { error } = await this.db.storage.from(BUCKET).remove(paths);
    if (error) throw new Error(error.message);
  }

  /**
   * Variante para deshacer una subida a medias: ahí el error que importa es el
   * original, no el del rollback. Devuelve si pudo limpiar.
   */
  async tryRemoveFromStorage(paths: string[]): Promise<boolean> {
    try {
      await this.removeFromStorage(paths);
      return true;
    } catch (e) {
      console.error('[Archivo] rollback de storage fallido:', paths, e);
      return false;
    }
  }

  async listFromStorage(prefix: string): Promise<{ id: string; name: string; metadata: Record<string, unknown> }[]> {
    const { data, error } = await this.db.storage
      .from(BUCKET)
      .list(prefix, { sortBy: { column: 'created_at', order: 'desc' } });
    if (error) throw new Error(error.message);
    return (data ?? []) as { id: string; name: string; metadata: Record<string, unknown> }[];
  }

  /** Descarga un fichero del bucket como Blob (para verlo o descargarlo con su nombre). */
  async download(path: string): Promise<Blob> {
    const { data, error } = await this.db.storage.from(BUCKET).download(path);
    if (error || !data) throw new Error(error?.message ?? 'No se pudo descargar el archivo');
    return data;
  }

  getPublicUrl(path: string): string {
    return this.db.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }
}
