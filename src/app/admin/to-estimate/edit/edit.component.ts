import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../../services/auth-supabase.service';
import { ExpedienteService } from '../../../services/expediente.service';
import { EstimacionService } from '../../../services/estimacion.service';
import { ArchivoService, TipoArchivo } from '../../../services/archivo.service';
import { PerfilRepository, PerfilNombre, PerfilInvitable } from '../../../data/perfil.repository';
import { InvitacionService } from '../../../services/invitacion.service';
import { EdgeErrorService } from '../../../services/edge-error.service';
import { MatterportService } from '../../../services/matterport.service';
import { MatterportModelo } from '../../../models/matterport.model';
import { MatterportInfoComponent } from '../../../shared/ui/matterport-info/matterport-info.component';
import { AvisoArchivadoComponent } from '../../../shared/ui/aviso-archivado/aviso-archivado.component';
import { ArchivarExpedienteComponent } from '../../../shared/ui/archivar-expediente/archivar-expediente.component';
import { BotonArchivarComponent } from '../../../shared/ui/archivar-expediente/boton-archivar.component';
import { ExpedienteDetalle, ArchivoRow, debeAvanzarEstado, nombreServicio } from '../../../models';
import { ServicioCompleto } from '../../../data/servicio.repository';
import { FILE_LIMITS, validateFile } from '../../../shared/validators/file.validator';
import { CampoExtra, CamposFaltantesComponent, listaEstable } from '../../../shared/ui/campos-faltantes/campos-faltantes.component';
import { VideoExpedienteComponent } from '../../../shared/ui/presentacion-videos/video-expediente.component';

@Component({
    selector: 'app-admin-to-estimate-edit',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [FormsModule, TranslatePipe, MatterportInfoComponent, AvisoArchivadoComponent, ArchivarExpedienteComponent, BotonArchivarComponent, CamposFaltantesComponent, VideoExpedienteComponent],
    templateUrl: './edit.component.html',
    styleUrl: './edit.component.css'
})
export class AdminToEstimateEditComponent implements OnInit {
  private auth              = inject(AuthSupabaseService);
  private sanitizer         = inject(DomSanitizer);
  private translate         = inject(TranslateService);
  private expedienteService = inject(ExpedienteService);
  private estimacionService = inject(EstimacionService);
  private archivoService    = inject(ArchivoService);
  private perfilRepo        = inject(PerfilRepository);
  private invitacionService = inject(InvitacionService);
  private edgeErr           = inject(EdgeErrorService);
  private matterportService = inject(MatterportService);
  private route             = inject(ActivatedRoute);
  private router            = inject(Router);

  user     = toSignal(this.auth.user$);
  detalle  = signal<ExpedienteDetalle | null>(null);
  /** Archivado: solo se editan datos; los estados no cambian. */
  archivado = computed(() => this.detalle()?.estado === 'archivado');

  /** Tras archivar: relee el expediente (estado) para ocultar el botón y avisar. */
  recargarTrasArchivar = async (): Promise<void> => {
    this.detalle.set(await this.expedienteService.getDetalle(this.expedienteId));
  };
  /** Todos los servicios del expediente, el principal primero. */
  servicios = signal<ServicioCompleto[]>([]);
  cargando = signal(true);
  errorMsg = signal<string>('');

  fechaVisita         = '';
  horaVisita          = '';
  descripcionProblema = '';
  notasInternas       = '';
  costoMin: number | null = null;
  costoMax: number | null = null;

  guardando       = signal(false);
  exitoMsg        = signal('');
  errorGuardado   = signal('');
  guardandoVisita = signal(false);
  exitoVisitaMsg  = signal('');
  errorVisitaMsg  = signal('');

  fotos      = signal<ArchivoRow[]>([]);
  documentos = signal<ArchivoRow[]>([]);

  subiendoFoto      = signal(false);
  subiendoDocumento = signal(false);
  errorFotos        = signal('');
  errorDocumentos   = signal('');

  hasDraft = signal(false);

  eliminando         = signal(false);
  errorEliminar      = signal('');
  confirmandoEliminar = signal(false);

  estimadores             = signal<PerfilNombre[]>([]);
  estimadorSeleccionadoId = signal<string>('');

  // ── Video de presentación del estimador ────────────────────────────────────
  // Se gestiona el del estimador *guardado*, no el del select: el enlace se
  // graba al momento y sólo lo ven el cliente y los constructores si es del
  // estimador asignado. Cambiar el select no basta hasta guardar.
  estimadorGuardadoId = signal<string>('');
  nombreEstimadorGuardado = computed(() => {
    const e = this.estimadores().find(x => x.id === this.estimadorGuardadoId());
    return e ? `${e.nombre} ${e.apellido}`.trim() : '';
  });
  estimadorSinGuardar = computed(() => this.estimadorSeleccionadoId() !== this.estimadorGuardadoId());

  // ── Invitación a constructores ─────────────────────────────────────────────
  constructores        = signal<PerfilInvitable[]>([]);
  invitadosIds         = signal<Set<string>>(new Set());
  seleccionInvitados   = signal<Set<string>>(new Set());
  // Contraseña que el administrador escribe para cada constructor, si decide
  // mandarle credenciales nuevas junto con la invitación.
  passwordsInvitados   = signal<Record<string, string>>({});
  enviandoInvitacion   = signal(false);
  abriendoATodos       = signal(false);
  // Abrir a todos borra la lista de invitados: se confirma antes de hacerlo.
  confirmarAbrirATodos = signal(false);
  exitoInvitacionMsg   = signal('');
  exitoInvitacionArgs  = signal<Record<string, number>>({});
  errorInvitacionMsg   = signal('');

  urlsTour         = signal<string[]>([]);
  collapsedSet     = signal<Set<number>>(new Set());
  editandoIndex    = signal<number | null>(null);
  editandoUrlTemp  = '';
  mostrandoFormAdd = signal(false);
  nuevoUrlInput    = '';
  guardandoTour    = signal(false);
  errorTour        = signal('');

  // Ficha de la propiedad escaneada (Matterport)
  matterportModelos = signal<MatterportModelo[]>([]);
  sincronizandoMp   = signal(false);
  errorMpClave      = signal('');
  exitoMpClave      = signal('');

  expedienteId = '';

  get formularioCompleto(): boolean {
    return !!(
      this.estimadorSeleccionadoId() &&
      this.fechaVisita &&
      this.horaVisita &&
      this.descripcionProblema.trim() &&
      this.costoValido
    );
  }

  get borradorValido(): boolean {
    return !!this.estimadorSeleccionadoId();
  }

  get costoValido(): boolean {
    if (this.costoMin === null && this.costoMax === null) return true;
    if (this.costoMin === null || this.costoMax === null) return false;
    return this.costoMin >= 0 && this.costoMax >= this.costoMin;
  }

  async ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) { this.cargando.set(false); return; }
    this.expedienteId = id;

    try {
      const [detalle, estimacion, estimadoresList, servicios] = await Promise.all([
        this.expedienteService.getDetalle(id),
        this.estimacionService.get(id),
        this.perfilRepo.findActivosByRoles(['estimador']),
        // Sin la lista, la ficha cae al principal de `detalle`: no tumba la página.
        this.expedienteService.getServiciosCompletos(id).catch(e => {
          console.error('[AdminToEstimateEdit] servicios:', e?.message ?? e);
          return [] as ServicioCompleto[];
        }),
      ]);
      this.detalle.set(detalle);
      this.servicios.set(servicios);

      // El estimador ya asignado se conserva como opción aunque hoy esté
      // inactivo o tenga otro rol, para no perder la asignación existente.
      let lista = estimadoresList;
      if (detalle.estimador_id && !lista.some(e => e.id === detalle.estimador_id)) {
        const asignado = await this.perfilRepo.findByIds([detalle.estimador_id]);
        lista = [...asignado, ...lista];
      }
      this.estimadores.set(lista);
      this.estimadorSeleccionadoId.set(detalle.estimador_id ?? '');
      this.estimadorGuardadoId.set(detalle.estimador_id ?? '');

      if (estimacion) {
        if (estimacion.fecha_visita_real) {
          this.fechaVisita = estimacion.fecha_visita_real.slice(0, 10);
          this.horaVisita  = estimacion.fecha_visita_real.slice(11, 16);
        }
        this.descripcionProblema = estimacion.descripcion_problemas;
        this.costoMin            = estimacion.costo_estimado;
        this.costoMax            = estimacion.costo_estimado_max;
        this.notasInternas       = estimacion.notas_internas;
        this.urlsTour.set(EstimacionService.parseUrls(estimacion.url_tour));
        this.hasDraft.set(true);
      }
    } catch (e: any) {
      this.errorMsg.set(e.message);
    } finally {
      this.cargando.set(false);
    }

    this.cargarArchivos();
    this.cargarMatterport();
    this.cargarInvitaciones();
  }

  // ── Invitación a constructores ─────────────────────────────────────────────

  /** Carga aparte del detalle: un fallo aquí no debe tumbar la página. */
  private async cargarInvitaciones() {
    try {
      const [constructores, invitados] = await Promise.all([
        this.perfilRepo.findActivosByRolesInvitables(['constructor']),
        this.invitacionService.getConstructorIdsInvitados(this.expedienteId),
      ]);
      this.constructores.set(constructores);
      this.invitadosIds.set(invitados);
    } catch (e: any) {
      console.error('[AdminToEstimateEdit] invitaciones:', e.message);
    }
  }

  /**
   * Se invita desde el expediente en estimación igual que desde el ya estimado:
   * «Enviar invitación-correo» guarda antes la estimación, y ese guardado es el
   * que lo pasa a `estimado` — único estado desde el que la función
   * `enviar-invitacion` acepta invitar.
   */
  get puedeInvitar(): boolean {
    const estado = this.detalle()?.estado;
    return estado === 'en_estimacion' || estado === 'estimado' || estado === 'en_oferta';
  }

  /**
   * Con ofertas ya en curso no se cambia quién ve el expediente: los
   * constructores que están preparando su oferta no deben perder el acceso, ni
   * entrar otros a mitad de la ronda.
   */
  get bloqueadoPorOferta(): boolean {
    return this.detalle()?.estado === 'en_oferta';
  }

  estaInvitado(id: string): boolean {
    return this.invitadosIds().has(id);
  }

  /** Pide confirmación antes de abrir el expediente a todos: borra invitados. */
  pedirAbrirATodos() {
    this.errorInvitacionMsg.set('');
    this.exitoInvitacionMsg.set('');
    this.confirmarAbrirATodos.set(true);
  }

  cancelarAbrirATodos() {
    this.confirmarAbrirATodos.set(false);
  }

  /**
   * «Todos los Constructores»: retira las invitaciones por correo y el
   * expediente vuelve a ser público — lo ve y puede ofertar cualquier
   * constructor, no solo los invitados.
   */
  async abrirATodosLosConstructores() {
    this.errorInvitacionMsg.set('');
    this.exitoInvitacionMsg.set('');
    this.confirmarAbrirATodos.set(false);

    this.abriendoATodos.set(true);
    try {
      await this.invitacionService.abrirATodosLosConstructores(this.expedienteId);
      this.seleccionInvitados.set(new Set());
      this.passwordsInvitados.set({});
      await this.cargarInvitaciones();
      this.exitoInvitacionArgs.set({});
      this.exitoInvitacionMsg.set('admin_invite.all_builders_done');
    } catch (e: any) {
      this.errorInvitacionMsg.set(this.edgeErr.clave(e, 'admin_invite.err_all_builders'));
    } finally {
      this.abriendoATodos.set(false);
    }
  }

  toggleSeleccionInvitado(id: string) {
    const s = new Set(this.seleccionInvitados());
    if (s.has(id)) s.delete(id); else s.add(id);
    this.seleccionInvitados.set(s);
  }

  passwordInvitado(id: string): string {
    return this.passwordsInvitados()[id] ?? '';
  }

  setPasswordInvitado(id: string, valor: string) {
    this.passwordsInvitados.update(prev => ({ ...prev, [id]: valor }));
  }

  /**
   * Contraseñas a mandar, solo las escritas. Enviar una implica *fijarla*: la
   * guardada está hasheada y no se puede leer. Las que se dejan vacías no tocan
   * el acceso del constructor, que entra con la suya de siempre.
   */
  private clavesEscritas(ids: string[]): Record<string, string> {
    const mapa = this.passwordsInvitados();
    const out: Record<string, string> = {};
    for (const id of ids) {
      const clave = (mapa[id] ?? '').trim();
      if (clave) out[id] = clave;
    }
    return out;
  }

  async enviarInvitaciones(): Promise<boolean> {
    this.errorInvitacionMsg.set('');
    this.exitoInvitacionMsg.set('');

    const ids = [...this.seleccionInvitados()];
    if (!ids.length) {
      this.errorInvitacionMsg.set('admin_invite.err_none');
      return false;
    }

    this.enviandoInvitacion.set(true);
    try {
      const r = await this.invitacionService.enviarInvitaciones(
        this.expedienteId, ids, this.clavesEscritas(ids),
      );
      // Los que fallaron no quedan invitados: la función revierte su registro.
      const enviadosIds = r.fallidos
        ? ids.filter(id => !r.errores.some(e => e.constructor_id === id))
        : ids;
      this.invitadosIds.update(prev => new Set([...prev, ...enviadosIds]));
      this.seleccionInvitados.set(new Set());
      this.passwordsInvitados.set({});
      this.exitoInvitacionArgs.set({ ok: r.enviados, ko: r.fallidos });
      this.exitoInvitacionMsg.set(r.fallidos ? 'admin_invite.success_partial' : 'admin_invite.success');
      return true;
    } catch (e: any) {
      // La plantilla traduce el contenido de este signal: se guarda la clave.
      this.errorInvitacionMsg.set(this.edgeErr.clave(e, 'admin_invite.err_send'));
      return false;
    } finally {
      this.enviandoInvitacion.set(false);
    }
  }

  /**
   * «Enviar invitación»: manda el correo y además hace lo mismo que «Enviar
   * estimación». La estimación se guarda primero para que el correo salga con
   * los datos recién grabados (visita, problemas observados, estimador).
   */
  async enviarInvitacionYEstimacion() {
    this.errorInvitacionMsg.set('');
    this.exitoInvitacionMsg.set('');

    if (!this.seleccionInvitados().size) {
      this.errorInvitacionMsg.set('admin_invite.err_none');
      return;
    }
    if (!(await this.guardarEstimacion())) {
      // `guardarEstimacion` ya dejó el motivo en su propio aviso; aquí solo se
      // señala que por eso no se envió ningún correo.
      this.errorInvitacionMsg.set('admin_invite.err_estimation_first');
      return;
    }
    await this.enviarInvitaciones();
  }

  /** Devuelve si la estimación quedó guardada: «Enviar invitación» lo encadena. */
  /** Intentos de guardar la estimación con campos sin completar. */
  intentosEst = signal(0);
  private faltantesEstables = listaEstable();
  private faltantesBorradorEstables = listaEstable();
  /** Qué botón se pulsó: el borrador exige menos que la estimación. */
  modoEst = signal<'borrador' | 'final'>('final');

  /** Lo que falta para guardar el borrador de la visita (reglas de `guardarVisita()`). */
  get faltantesBorrador(): CampoExtra[] {
    const l: CampoExtra[] = [];
    if (!this.estimadorSeleccionadoId()) l.push({ etiqueta: 'admin_estimate.estimador_label', destino: 'est-estimador' });
    if (!this.fechaVisita) l.push({ etiqueta: 'estimator_file.real_date', destino: 'est-fecha' });
    if (!this.horaVisita) l.push({ etiqueta: 'file.hour', destino: 'est-hora' });
    return this.faltantesBorradorEstables(l);
  }

  /**
   * Lo que falta para guardar la estimación, con las reglas de
   * `guardarEstimacion()`. Los campos son `ngModel`: el resumen recibe la lista.
   */
  get faltantesEst(): CampoExtra[] {
    const l: CampoExtra[] = [];
    if (!this.estimadorSeleccionadoId()) l.push({ etiqueta: 'admin_estimate.estimador_label', destino: 'est-estimador' });
    if (!this.fechaVisita) l.push({ etiqueta: 'estimator_file.real_date', destino: 'est-fecha' });
    if (!this.horaVisita) l.push({ etiqueta: 'file.hour', destino: 'est-hora' });
    if (!this.descripcionProblema.trim()) l.push({ etiqueta: 'estimator_file.problems_observed', destino: 'est-problemas' });
    if (!this.costoValido) {
      // Si se da un coste, van los dos y el máximo no baja del mínimo.
      const min = this.costoMin, max = this.costoMax;
      if (min === null) l.push({ destino: 'est-costo-min' });
      else if (min < 0) l.push({ destino: 'est-costo-min', motivo: 'missing_fields.reason_range' });
      if (max === null) l.push({ destino: 'est-costo-max' });
      else if (min !== null && max < min) l.push({ destino: 'est-costo-max', motivo: 'missing_fields.reason_below_min' });
    }
    return this.faltantesEstables(l);
  }

  async guardarEstimacion(): Promise<boolean> {
    this.errorGuardado.set('');
    this.exitoMsg.set('');

    // Todo lo que falta, de una vez, en el resumen bajo los botones.
    this.modoEst.set('final');
    if (this.faltantesEst.length) {
      this.intentosEst.update(n => n + 1);
      return false;
    }

    if (!this.fechaVisita || !this.horaVisita) {
      this.errorGuardado.set('estimator_form.err_visit');
      return false;
    }
    if (!this.descripcionProblema.trim()) {
      this.errorGuardado.set('estimator_form.err_problems');
      return false;
    }
    if (!this.costoValido) {
      this.errorGuardado.set('estimator_form.err_cost');
      return false;
    }

    const estimadorId = this.estimadorSeleccionadoId();
    if (!estimadorId) { this.errorGuardado.set('admin_estimate.err_estimador'); return false; }

    this.guardando.set(true);
    try {
      await Promise.all([
        this.estimacionService.guardar(this.expedienteId, estimadorId, {
          fechaVisita:          this.fechaVisita,
          horaVisita:           this.horaVisita,
          descripcionProblemas: this.descripcionProblema.trim(),
          costoMin:             this.costoMin,
          costoMax:             this.costoMax,
          notasInternas:        this.notasInternas.trim(),
          urlTour:              EstimacionService.serializeUrls(this.urlsTour()),
        }),
        this.expedienteService.asignarEstimador(this.expedienteId, estimadorId),
      ]);
      // El expediente solo avanza a `estimado` si aún no llegó ahí. Reeditar la
      // estimación de uno ya en oferta, adjudicado o contratado no debe hacerlo
      // retroceder, ni reactivar uno cancelado.
      if (debeAvanzarEstado(this.detalle()?.estado, 'estimado')) {
        await this.expedienteService.actualizarEstado(this.expedienteId, 'estimado');
        this.detalle.update(d => d ? { ...d, estado: 'estimado' } : d);
      }
      // El video pasa a ser el del estimador recién guardado.
      this.estimadorGuardadoId.set(estimadorId);
      this.hasDraft.set(true);
      this.exitoMsg.set('estimator_form.success_estimation');
      return true;
    } catch (e: any) {
      this.errorGuardado.set(e.message);
      return false;
    } finally {
      this.guardando.set(false);
    }
  }

  async guardarVisita() {
    this.errorVisitaMsg.set('');
    this.exitoVisitaMsg.set('');

    this.modoEst.set('borrador');
    if (this.faltantesBorrador.length) {
      this.intentosEst.update(n => n + 1);
      return;
    }

    if (!this.fechaVisita || !this.horaVisita) {
      this.errorVisitaMsg.set('estimator_form.err_visit');
      return;
    }

    const estimadorId = this.estimadorSeleccionadoId();
    if (!estimadorId) { this.errorVisitaMsg.set('admin_estimate.err_estimador'); return; }

    this.guardandoVisita.set(true);
    try {
      await Promise.all([
        this.estimacionService.guardar(this.expedienteId, estimadorId, {
          fechaVisita:          this.fechaVisita,
          horaVisita:           this.horaVisita,
          descripcionProblemas: this.descripcionProblema.trim(),
          costoMin:             this.costoMin,
          costoMax:             this.costoMax,
          notasInternas:        this.notasInternas.trim(),
          urlTour:              EstimacionService.serializeUrls(this.urlsTour()),
        }),
        this.expedienteService.asignarEstimador(this.expedienteId, estimadorId),
      ]);
      // El video pasa a ser el del estimador recién guardado.
      this.estimadorGuardadoId.set(estimadorId);
      this.hasDraft.set(true);
      this.exitoVisitaMsg.set('estimator_form.success_draft');
    } catch (e: any) {
      this.errorVisitaMsg.set(e.message);
    } finally {
      this.guardandoVisita.set(false);
    }
  }

  // ── Archivos ──────────────────────────────────────────────────────────────

  private async cargarArchivos() {
    const { fotos, documentos } = await this.archivoService.cargarTodos(this.expedienteId);
    this.fotos.set(fotos);
    this.documentos.set(documentos);
  }

  private async recargar(tipo: TipoArchivo) {
    const data = await this.archivoService.cargarPorTipo(this.expedienteId, tipo);
    if (tipo === 'foto')      this.fotos.set(data);
    if (tipo === 'documento') this.documentos.set(data);
  }

  // ── Fotos del sitio / Documentos técnicos ──────────────────────────────────
  // El `accept` de un <input file> sólo filtra el diálogo, no el arrastre. Como
  // FILE_LIMITS.DOCUMENTO.types admite '' (MIME vacío de .csv/.txt), un archivo
  // soltado con MIME desconocido pasaría: se valida también la extensión.
  private readonly DOC_EXT = ['.pdf','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.txt','.csv'];

  async subirFotos(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    await this.procesarFotos(files);
  }

  async subirDocumentos(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    await this.procesarDocumentos(files);
  }

  private async procesarFotos(files: File[]) {
    if (!files.length || this.subiendoFoto()) return;
    const userId = this.user()?.id;
    if (!userId) return;
    this.errorFotos.set('');
    for (const file of files) {
      const err = validateFile(file, FILE_LIMITS.FOTO.maxBytes, FILE_LIMITS.FOTO.types);
      if (err) { this.errorFotos.set(err); return; }
    }
    this.subiendoFoto.set(true);
    try {
      for (const file of files) await this.archivoService.subir(this.expedienteId, 'foto', file, userId);
      await this.recargar('foto');
    } catch (e: any) { this.errorFotos.set(e.message); }
    finally { this.subiendoFoto.set(false); }
  }

  private async procesarDocumentos(files: File[]) {
    if (!files.length || this.subiendoDocumento()) return;
    const userId = this.user()?.id;
    if (!userId) return;
    this.errorDocumentos.set('');
    for (const file of files) {
      const nombre = file.name.toLowerCase();
      const punto  = nombre.lastIndexOf('.');
      const ext    = punto >= 0 ? nombre.slice(punto) : '';
      if (!this.DOC_EXT.includes(ext)) { this.errorDocumentos.set('validation.file_type'); return; }
      const err = validateFile(file, FILE_LIMITS.DOCUMENTO.maxBytes, FILE_LIMITS.DOCUMENTO.types);
      if (err) { this.errorDocumentos.set(err); return; }
    }
    this.subiendoDocumento.set(true);
    try {
      for (const file of files) await this.archivoService.subir(this.expedienteId, 'documento', file, userId);
      await this.recargar('documento');
    } catch (e: any) { this.errorDocumentos.set(e.message); }
    finally { this.subiendoDocumento.set(false); }
  }

  // ── Arrastrar y soltar ─────────────────────────────────────────────────────
  dragFotos = signal(false);
  dragDocs  = signal(false);

  onDragOverFotos(e: DragEvent) {
    e.preventDefault();
    if (!this.subiendoFoto()) this.dragFotos.set(true);
  }
  onDragLeaveFotos() { this.dragFotos.set(false); }
  async onDropFotos(e: DragEvent) {
    e.preventDefault();
    this.dragFotos.set(false);
    await this.procesarFotos(Array.from(e.dataTransfer?.files ?? []));
  }

  onDragOverDocs(e: DragEvent) {
    e.preventDefault();
    if (!this.subiendoDocumento()) this.dragDocs.set(true);
  }
  onDragLeaveDocs() { this.dragDocs.set(false); }
  async onDropDocs(e: DragEvent) {
    e.preventDefault();
    this.dragDocs.set(false);
    await this.procesarDocumentos(Array.from(e.dataTransfer?.files ?? []));
  }

  async eliminarArchivo(archivo: ArchivoRow, tipo: TipoArchivo) {
    const setError = tipo === 'foto' ? this.errorFotos : this.errorDocumentos;
    setError.set('');
    try {
      await this.archivoService.eliminar(archivo);
      await this.recargar(tipo);
    } catch (e: any) { setError.set(e.message); }
  }

  publicUrl(storagePath: string): string {
    return this.archivoService.publicUrl(storagePath);
  }

  verArchivo(archivo: ArchivoRow) {
    window.open(this.publicUrl(archivo.url_storage), '_blank');
  }

  formatTamano(bytes: number): string {
    if (bytes < 1_024)     return `${bytes} B`;
    if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(1)} KB`;
    return `${(bytes / 1_048_576).toFixed(1)} MB`;
  }

  formatFecha(valor: string): string {
    if (!valor) return '—';
    const raw = valor.includes('T') ? valor.split('T')[0] : valor;
    const d   = new Date(`${raw}T00:00:00`);
    if (isNaN(d.getTime())) return '—';
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.translate.currentLang] ?? 'fr-CA';
    const parts  = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).formatToParts(d);
    const p: Record<string, string> = {};
    for (const part of parts) p[part.type] = part.value;
    return this.translate.currentLang === 'en'
      ? `${p['month']} ${p['day']}, ${p['year']}`
      : `${p['day']} ${p['month']} ${p['year']}`;
  }

  formatHora(valor: string): string {
    if (!valor) return '—';
    const d = new Date(valor);
    if (isNaN(d.getTime())) return '—';
    const localeMap: Record<string, string> = { es: 'es-CA', en: 'en-US', fr: 'fr-CA' };
    const locale = localeMap[this.translate.currentLang] ?? 'es-CA';
    return d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  }

  // ── Tour multi-video ──────────────────────────────────────────────────────

  getSafeUrl(url: string): SafeResourceUrl {
    return this.sanitizer.bypassSecurityTrustResourceUrl(url);
  }

  get nuevoUrlSafe(): SafeResourceUrl | null {
    const url = this.nuevoUrlInput.trim();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  }

  get editandoUrlSafe(): SafeResourceUrl | null {
    const url = this.editandoUrlTemp.trim();
    return url ? this.sanitizer.bypassSecurityTrustResourceUrl(url) : null;
  }

  // ── Ficha Matterport ───────────────────────────────────────────────────────

  /** Ficha guardada. Un fallo aquí no debe tumbar la pantalla del expediente. */
  private async cargarMatterport() {
    try {
      this.matterportModelos.set(await this.matterportService.getPorExpediente(this.expedienteId));
    } catch (e: any) {
      console.error('[AdminToEstimateEdit] matterport:', e.message);
    }
  }

  /**
   * Vuelve a pedir la ficha a Matterport y la guarda. `silencioso` es la
   * llamada automática tras tocar las URLs del tour: ahí no se anuncia nada, y
   * un tour recién borrado (`expediente_sin_tour`) no es un error que enseñar.
   */
  async sincronizarMatterport(silencioso = false) {
    if (this.sincronizandoMp()) return;
    this.errorMpClave.set('');
    this.exitoMpClave.set('');
    this.sincronizandoMp.set(true);
    try {
      const resultado = await this.matterportService.sincronizar(this.expedienteId);
      await this.cargarMatterport();
      if (!silencioso) {
        this.exitoMpClave.set(resultado.fallidos > 0 ? 'matterport.sync_partial' : 'matterport.sync_ok');
      }
    } catch (e: any) {
      // La función borra las fichas huérfanas antes de fallar: hay que releer.
      await this.cargarMatterport();
      if (silencioso) return;
      this.errorMpClave.set(this.edgeErr.clave(e, 'edge_errors.error_interno'));
    } finally {
      this.sincronizandoMp.set(false);
    }
  }

  mostrarFormAgregarVideo() {
    this.nuevoUrlInput = '';
    this.editandoIndex.set(null);
    this.mostrandoFormAdd.set(true);
  }

  cancelarAgregarVideo() {
    this.mostrandoFormAdd.set(false);
    this.nuevoUrlInput = '';
    this.errorTour.set('');
  }

  async agregarVideo() {
    const url = this.nuevoUrlInput.trim();
    if (!url) return;
    const nuevaLista = [...this.urlsTour(), url];
    this.errorTour.set('');
    this.guardandoTour.set(true);
    try {
      if (this.hasDraft()) {
        await this.estimacionService.actualizarUrlsTour(this.expedienteId, nuevaLista);
      }
      this.urlsTour.set(nuevaLista);
      this.mostrandoFormAdd.set(false);
      this.nuevoUrlInput = '';
      // La ficha se rehace sola: nadie debería tener que pedirla a mano.
      if (this.hasDraft()) this.sincronizarMatterport(true);
    } catch (e: any) {
      this.errorTour.set(e.message);
    } finally {
      this.guardandoTour.set(false);
    }
  }

  iniciarEdicionVideo(i: number) {
    this.editandoIndex.set(i);
    this.editandoUrlTemp = this.urlsTour()[i];
    this.mostrandoFormAdd.set(false);
    this.errorTour.set('');
  }

  cancelarEdicionVideo() {
    this.editandoIndex.set(null);
    this.editandoUrlTemp = '';
    this.errorTour.set('');
  }

  async guardarEdicionVideo() {
    const i = this.editandoIndex();
    if (i === null) return;
    const url = this.editandoUrlTemp.trim();
    if (!url) return;
    const nuevaLista = [...this.urlsTour()];
    nuevaLista[i] = url;
    this.errorTour.set('');
    this.guardandoTour.set(true);
    try {
      if (this.hasDraft()) {
        await this.estimacionService.actualizarUrlsTour(this.expedienteId, nuevaLista);
      }
      this.urlsTour.set(nuevaLista);
      this.editandoIndex.set(null);
      this.editandoUrlTemp = '';
      // La ficha se rehace sola: nadie debería tener que pedirla a mano.
      if (this.hasDraft()) this.sincronizarMatterport(true);
    } catch (e: any) {
      this.errorTour.set(e.message);
    } finally {
      this.guardandoTour.set(false);
    }
  }

  async eliminarVideo(i: number) {
    const nuevaLista = this.urlsTour().filter((_, idx) => idx !== i);
    this.errorTour.set('');
    this.guardandoTour.set(true);
    try {
      if (this.hasDraft()) {
        await this.estimacionService.actualizarUrlsTour(this.expedienteId, nuevaLista);
      }
      this.urlsTour.set(nuevaLista);
      const rebuilt = new Set<number>();
      for (const idx of this.collapsedSet()) {
        if (idx < i) rebuilt.add(idx);
        else if (idx > i) rebuilt.add(idx - 1);
      }
      this.collapsedSet.set(rebuilt);
      if (this.editandoIndex() === i) { this.editandoIndex.set(null); this.editandoUrlTemp = ''; }
      // La ficha se rehace sola: nadie debería tener que pedirla a mano.
      if (this.hasDraft()) this.sincronizarMatterport(true);
    } catch (e: any) {
      this.errorTour.set(e.message);
    } finally {
      this.guardandoTour.set(false);
    }
  }

  isExpanded(i: number): boolean {
    return !this.collapsedSet().has(i);
  }

  toggleExpandVideo(i: number) {
    const s = new Set(this.collapsedSet());
    if (s.has(i)) s.delete(i); else s.add(i);
    this.collapsedSet.set(s);
  }

  get estimadorSeleccionadoNombre(): string {
    const id = this.estimadorSeleccionadoId();
    if (!id) return '';
    const est = this.estimadores().find(e => e.id === id);
    return est ? `${est.nombre} ${est.apellido}` : '';
  }

  get servicioNombre(): string {
    const d = this.detalle();
    if (!d) return '';
    const lang = this.translate.currentLang;
    if (lang === 'en') return d.servicio_nombre_en || d.servicio_nombre;
    if (lang === 'fr') return d.servicio_nombre_fr || d.servicio_nombre;
    return d.servicio_nombre;
  }

  /** Nombres de todos los servicios en el idioma activo; el principal primero. */
  get serviciosNombres(): { id: number; nombre: string }[] {
    const lang = this.translate.currentLang;
    const lista = this.servicios().map(s => ({ id: s.id, nombre: nombreServicio(s, lang) }));
    return lista.length ? lista : [{ id: -1, nombre: this.servicioNombre }];
  }

  // Archivado: eliminar la estimación devuelve el expediente a 'nuevo', y la
  // base no deja cambiar el estado de un archivado.
  get puedeEliminar(): boolean {
    const estado = this.detalle()?.estado;
    return this.hasDraft() && estado !== 'adjudicado' && estado !== 'contratado' && estado !== 'archivado';
  }

  async eliminarEstimacion() {
    if (!this.puedeEliminar) return;
    this.errorEliminar.set('');
    this.eliminando.set(true);
    try {
      await this.archivoService.eliminarTodos(this.expedienteId);
      await this.estimacionService.eliminar(this.expedienteId);
      await this.expedienteService.liberar(this.expedienteId);
      this.router.navigate(['/admin/to-estimate']);
    } catch (e: any) {
      this.errorEliminar.set(e.message);
      this.confirmandoEliminar.set(false);
    } finally {
      this.eliminando.set(false);
    }
  }

  // Un archivado no sale en admin/to-estimate: se vuelve a su propia lista.
  volver() { this.router.navigate([this.archivado() ? '/admin/archived' : '/admin/to-estimate']); }
}
