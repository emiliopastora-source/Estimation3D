import { Injectable, inject } from '@angular/core';
import { ArchivoService } from './archivo.service';
import { ExpedienteService } from './expediente.service';
import { SeguimientoService } from './seguimiento.service';
import { PerfilVideoService } from './perfil-video.service';
import {
  PerfilRepository,
  EstimacionRepository,
  OfertaRepository,
  ContratoRepository,
} from '../data';
import { ArchivoRow } from '../models';
import { DbPerfilVideo } from '../types/supabase';

export type TipoArchivo = 'foto' | 'video' | 'documento';
export type RolSubida   = 'cliente' | 'estimador' | 'constructor' | 'administrador' | 'desconocido';
export type FuenteArchivo = 'expediente' | 'estimacion' | 'oferta' | 'contrato' | 'reporte' | 'presentacion';

const ORDEN_ROLES: RolSubida[] = ['cliente', 'estimador', 'constructor', 'administrador', 'desconocido'];

// Un archivo de cualquier fuente del ciclo del expediente, con tipo, origen y
// autor ya resueltos, y una URL lista para abrir.
export interface ArchivoVM {
  id:              string;
  archivoId?:      string;          // id real de la fila `archivo` (para borrar); undefined si no aplica
  nombre:          string;
  tipo:            TipoArchivo;
  fuente:          FuenteArchivo;
  url:             string;          // URL lista para abrir (pública, firmada o externa)
  urlStorage:      string;          // ruta en bucket 'archivos' (solo para borrar; '' si no aplica)
  esExterno:       boolean;         // enlace externo (tour 3D) → sin descarga ni borrado
  mimeType:        string;
  tamanoBytes:     number;
  subidoPor:       string | null;
  subidoPorNombre: string;
  subidoPorRol:    RolSubida;
  esPropio:        boolean;         // archivo propio en storage → borrable por RLS
  esContrato?:     boolean;         // contrato que el constructor adjuntó a su oferta
  // Sólo en fuente 'presentacion': el video de presentación (se abre en el
  // reproductor, no por URL) y la URL firmada de su miniatura.
  presentacion?:   DbPerfilVideo;
  miniatura?:      string | null;
}

export interface GrupoRolVM {
  rol:      RolSubida;
  archivos: ArchivoVM[];
}

export interface ExpedienteArchivosVM {
  expedienteId: string;
  numero:       string;
  estado:       string;
  total:        number;
  conteo:       { foto: number; video: number; documento: number };
  grupos:       GrupoRolVM[];
}

@Injectable({ providedIn: 'root' })
export class DocumentosClienteService {
  private expedienteService  = inject(ExpedienteService);
  private archivoService     = inject(ArchivoService);
  private seguimientoService = inject(SeguimientoService);
  private perfilRepo         = inject(PerfilRepository);
  private estimacionRepo     = inject(EstimacionRepository);
  private ofertaRepo         = inject(OfertaRepository);
  private contratoRepo       = inject(ContratoRepository);
  private perfilVideoService = inject(PerfilVideoService);

  async getExpedientesConArchivos(clienteId: string): Promise<ExpedienteArchivosVM[]> {
    const expedientes = await this.expedienteService.getMisExpedientes(clienteId);
    if (!expedientes.length) return [];

    const [crudos, presentaciones] = await Promise.all([
      Promise.all(expedientes.map(e => this.recolectar(e.id, e.numero))),
      this.presentaciones(expedientes.map(e => e.id)),
    ]);

    // Resolver nombre + rol de todos los autores en una sola consulta.
    const autorIds = [...new Set([
      ...crudos.flatMap(c => c.autorIds),
      ...[...presentaciones.values()].flat().map(p => p.subidoPor as string),
    ])];
    const perfiles = await this.perfilRepo.findNombreRolByIds(autorIds);
    const perfilPorId = new Map(perfiles.map(p => [p.id, p]));
    const nombreDe = (id: string | null): string => {
      const p = id ? perfilPorId.get(id) : null;
      return p ? `${p.nombre ?? ''} ${p.apellido ?? ''}`.trim() || '—' : '—';
    };

    // Rol autoritativo: el del perfil del autor si se conoce; si no, el
    // provisional asignado por la fuente (p. ej. contrato → administrador).
    const rolDe = (it: { subidoPor: string | null; subidoPorRol: RolSubida }): RolSubida => {
      if (it.subidoPor) {
        const p = perfilPorId.get(it.subidoPor);
        if (p?.rol) return p.rol as RolSubida;
      }
      return it.subidoPorRol;
    };

    return expedientes.map((e, i) => {
      // Las presentaciones van primero: cada persona abre su grupo con su video.
      const items = [...(presentaciones.get(e.id) ?? []), ...crudos[i].items];
      const vms: ArchivoVM[] = items.map(it => ({
        ...it,
        subidoPorNombre: it.subidoPorNombre ?? nombreDe(it.subidoPor),
        subidoPorRol:    rolDe(it),
        esPropio:        it.fuente === 'expediente' && !!it.subidoPor && it.subidoPor === clienteId,
      }));

      const grupos: GrupoRolVM[] = ORDEN_ROLES
        .map(rol => ({ rol, archivos: vms.filter(v => v.subidoPorRol === rol) }))
        .filter(g => g.archivos.length > 0);

      return {
        expedienteId: e.id,
        numero:       e.numero,
        estado:       e.estado,
        total:        vms.length,
        conteo: {
          foto:      vms.filter(v => v.tipo === 'foto').length,
          video:     vms.filter(v => v.tipo === 'video').length,
          documento: vms.filter(v => v.tipo === 'documento').length,
        },
        grupos,
      };
    });
  }

  /**
   * Archivos de UN expediente (todas las fuentes y roles), con autor/rol
   * resueltos. Misma data que `getExpedientesConArchivos` pero acotada a un
   * expediente — para el módulo "Mis documentos" del dashboard del cliente.
   * Con `presentaciones`, también los videos de presentación del estimador y
   * de los constructores (fuente 'presentacion'), al principio.
   */
  async getArchivosDeExpediente(
    expedienteId: string,
    numero: string,
    clienteId: string,
    opciones: { presentaciones?: boolean } = {},
  ): Promise<ArchivoVM[]> {
    const [crudo, presentaciones] = await Promise.all([
      this.recolectar(expedienteId, numero),
      opciones.presentaciones
        ? this.presentaciones([expedienteId]).then(m => m.get(expedienteId) ?? [])
        : Promise.resolve([]),
    ]);
    const items    = [...presentaciones, ...crudo.items];
    const autorIds = [...new Set([...crudo.autorIds, ...presentaciones.map(p => p.subidoPor as string)])];
    const perfiles    = await this.perfilRepo.findNombreRolByIds(autorIds);
    const perfilPorId = new Map(perfiles.map(p => [p.id, p]));
    const nombreDe = (id: string | null): string => {
      const p = id ? perfilPorId.get(id) : null;
      return p ? `${p.nombre ?? ''} ${p.apellido ?? ''}`.trim() || '—' : '—';
    };
    const rolDe = (it: { subidoPor: string | null; subidoPorRol: RolSubida }): RolSubida => {
      if (it.subidoPor) {
        const p = perfilPorId.get(it.subidoPor);
        if (p?.rol) return p.rol as RolSubida;
      }
      return it.subidoPorRol;
    };
    return items.map(it => ({
      ...it,
      subidoPorNombre: it.subidoPorNombre ?? nombreDe(it.subidoPor),
      subidoPorRol:    rolDe(it),
      esPropio:        it.fuente === 'expediente' && !!it.subidoPor && it.subidoPor === clienteId,
    }));
  }

  // ── Videos de presentación (estimador y constructores) ─────────────────────
  // No son filas de `archivo`: viven en `perfil_video` (bucket privado) y se
  // enlazan al expediente con `expediente_video`. Sólo para ver: ni descarga
  // ni borrado. Una consulta para todos los expedientes; si falla, la pantalla
  // sigue con el resto de archivos.
  private async presentaciones(expedienteIds: string[]): Promise<Map<string,
    (Omit<ArchivoVM, 'subidoPorNombre'> & { subidoPorNombre?: string })[]>> {
    const porExpediente = new Map<string, (Omit<ArchivoVM, 'subidoPorNombre'> & { subidoPorNombre?: string })[]>();
    try {
      const enlaces = await this.perfilVideoService.enExpedientes(expedienteIds);
      if (!enlaces.length) return porExpediente;
      const unicos = [...new Map(enlaces.map(l => [l.video.id, l.video])).values()];
      const miniaturas = await this.perfilVideoService.urlsMiniaturas(unicos).catch(() => ({} as Record<string, string>));
      for (const { expedienteId, video: v } of enlaces) {
        const lista = porExpediente.get(expedienteId) ?? [];
        lista.push({
          id:           `pre:${expedienteId}:${v.id}`,
          nombre:       v.titulo,
          tipo:         'video',
          fuente:       'presentacion',
          url:          '',
          urlStorage:   '',
          esExterno:    false,
          mimeType:     v.mime_type,
          tamanoBytes:  v.tamano_bytes,
          subidoPor:    v.perfil_id,
          // Provisional, se ajusta con el perfil. El cliente ve el perfil de
          // los constructores con oferta en su expediente (los únicos cuyos
          // videos ve); el único que puede no ver es el de un estimador.
          subidoPorRol: 'estimador',
          esPropio:     false,
          presentacion: v,
          miniatura:    miniaturas[v.id] ?? null,
        });
        porExpediente.set(expedienteId, lista);
      }
    } catch (e) {
      console.warn('[DocumentosCliente] videos de presentación:', e);
    }
    return porExpediente;
  }

  // ── Recolección por expediente (todas las fuentes) ──────────────────────────
  // Devuelve items parciales (sin nombre resuelto) + los ids de autor a resolver.
  private async recolectar(expedienteId: string, numero: string): Promise<{
    items: (Omit<ArchivoVM, 'subidoPorNombre'> & { subidoPorNombre?: string })[];
    autorIds: string[];
  }> {
    // Todos los contratos del expediente (uno por constructor adjudicado), no
    // solo el último: cada uno aporta su PDF y la media de su obra.
    const [archExp, estim, ofertas, contratos] = await Promise.all([
      this.archivoService.cargarTodos(expedienteId),
      this.estimacionRepo.findByExpedienteId(expedienteId),
      this.ofertaRepo.findByExpedienteId(expedienteId),
      this.contratoRepo.findAllByExpedienteId(expedienteId).catch(() => []),
    ]);

    const items: (Omit<ArchivoVM, 'subidoPorNombre'> & { subidoPorNombre?: string })[] = [];
    const autorIds = new Set<string>();

    // A. Archivos subidos directamente al expediente (cliente / estimador).
    const mapExp = (rows: ArchivoRow[], tipo: TipoArchivo) => {
      for (const a of rows) {
        if (a.subido_por) autorIds.add(a.subido_por);
        items.push({
          id:           `exp:${a.id}`,
          archivoId:    a.id,
          nombre:       a.nombre_archivo,
          tipo,
          fuente:       'expediente',
          url:          this.archivoService.publicUrl(a.url_storage),
          urlStorage:   a.url_storage,
          esExterno:    false,
          mimeType:     a.mime_type,
          tamanoBytes:  a.tamano_bytes,
          subidoPor:    a.subido_por ?? null,
          subidoPorRol: 'desconocido',     // se ajusta tras resolver perfil
          esPropio:     false,             // se ajusta abajo
        });
      }
    };
    mapExp(archExp.fotos, 'foto');
    mapExp(archExp.videos, 'video');
    mapExp(archExp.documentos, 'documento');

    // B. Videos 3D del estimador (estimacion.url_tour → enlaces externos).
    const tours = this.parseUrls(estim?.url_tour ?? null);
    if (estim?.estimador_id) autorIds.add(estim.estimador_id);
    tours.forEach((url, idx) => {
      items.push({
        id:              `tour:${expedienteId}:${idx}`,
        nombre:          `Tour 3D ${idx + 1}`,
        tipo:            'video',
        fuente:          'estimacion',
        url,
        urlStorage:      '',
        esExterno:       true,
        mimeType:        '',
        tamanoBytes:     0,
        subidoPor:       estim?.estimador_id ?? null,
        subidoPorRol:    'estimador',
        esPropio:        false,
      });
    });

    // C. Archivos de las ofertas (constructor).
    const ofertasArch = await Promise.all(
      ofertas.map(async o => ({ o, arch: await this.archivoService.cargarPorOferta(o.id) })),
    );
    for (const { o, arch } of ofertasArch) {
      if (o.constructor_id) autorIds.add(o.constructor_id);
      const push = (rows: ArchivoRow[], tipo: TipoArchivo) => {
        for (const a of rows) {
          items.push({
            id:           `ofe:${a.id}`,
            archivoId:    a.id,
            nombre:       a.nombre_archivo,
            tipo,
            fuente:       'oferta',
            url:          this.archivoService.publicUrl(a.url_storage),
            urlStorage:   a.url_storage,
            esExterno:    false,
            mimeType:     a.mime_type,
            tamanoBytes:  a.tamano_bytes,
            subidoPor:    o.constructor_id ?? null,
            subidoPorRol: 'constructor',
            esPropio:     false,
            esContrato:   !!a.es_contrato,
          });
        }
      };
      // `cargarPorOferta` ya trae el contrato el primero.
      push(arch.documentos, 'documento');
      push(arch.videos, 'video');
    }

    // D. Contratos (PDF firmado en bucket 'contratos'), uno por contrato. Con
    //    varios, el nombre del constructor distingue un PDF de otro. Si la
    //    oferta trae el contrato del constructor, ese es el contrato (ya está
    //    arriba, en C, marcado): el PDF de la plataforma no se lista.
    const ofertasConContrato = new Set(
      ofertasArch.filter(({ arch }) => arch.documentos.some(d => d.es_contrato)).map(({ o }) => o.id));
    const conPdf = contratos.filter(c => !!c.url_pdf && !ofertasConContrato.has(c.oferta_id));
    const urls = await this.contratoRepo
      .getSignedUrls(conPdf.map(c => c.url_pdf as string))
      .catch(() => new Map<string, string>());
    for (const c of conPdf) {
      const url = urls.get(c.url_pdf as string);
      if (!url) continue;            // sin acceso al PDF firmado: se omite
      items.push({
        id:              `ctr:${c.id}`,
        nombre:          contratos.length > 1
                           ? `Contrato ${numero} — ${c.constructor_nombre}.pdf`
                           : `Contrato ${numero}.pdf`,
        tipo:            'documento',
        fuente:          'contrato',
        url,
        urlStorage:      '',
        esExterno:       true,            // bucket distinto: sin borrado vía 'archivos'
        mimeType:        'application/pdf',
        tamanoBytes:     0,
        subidoPor:       null,
        subidoPorNombre: 'Estimation3D',
        subidoPorRol:    'administrador',
        esPropio:        false,
      });
    }

    // E. Seguimiento de obra: media de los partes (constructor) de cada contrato.
    if (contratos.length) {
      const segs = await this.seguimientoService.getSeguimientosByContratoIds(contratos.map(c => c.id));
      if (segs.length) {
        const reportes = await this.seguimientoService.getReportesBySeguimientoIds(segs.map(sg => sg.id));
        if (reportes.length) {
          const media = await this.archivoService.cargarPorReportes(reportes.map(r => r.id));
          for (const bucket of media.values()) {
            const push = (rows: { id: string; nombre_archivo: string; url_storage: string; mime_type: string; tamano_bytes: number; subido_por?: string }[], tipo: TipoArchivo) => {
              for (const a of rows) {
                if (a.subido_por) autorIds.add(a.subido_por);
                items.push({
                  id:           `rep:${a.id}`,
                  archivoId:    a.id,
                  nombre:       a.nombre_archivo,
                  tipo,
                  fuente:       'reporte',
                  url:          this.archivoService.publicUrl(a.url_storage),
                  urlStorage:   a.url_storage,
                  esExterno:    false,
                  mimeType:     a.mime_type,
                  tamanoBytes:  a.tamano_bytes,
                  subidoPor:    a.subido_por ?? null,
                  subidoPorRol: 'constructor',
                  esPropio:     false,
                });
              }
            };
            push(bucket.fotos, 'foto');
            push(bucket.videos, 'video');
            push(bucket.documentos, 'documento');
          }
        }
      }
    }

    return { items, autorIds: [...autorIds] };
  }

  // url_tour es un JSON array de URLs o una sola URL.
  private parseUrls(raw: string | null): string[] {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((u): u is string => typeof u === 'string' && !!u);
    } catch { /* no es JSON: una sola URL */ }
    return [raw];
  }
}
