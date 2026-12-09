import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { DomSanitizer, SafeResourceUrl } from '@angular/platform-browser';
import { toSignal } from '@angular/core/rxjs-interop';
import { map } from 'rxjs';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../services/auth-supabase.service';
import { FILE_LIMITS } from '../../shared/validators/file.validator';
import { ExpedienteService } from '../../services/expediente.service';
import { ArchivoService } from '../../services/archivo.service';
import { OfertaService } from '../../services/oferta.service';
import { MatterportService } from '../../services/matterport.service';
import { MatterportModelo } from '../../models/matterport.model';
import { MatterportInfoComponent } from '../../shared/ui/matterport-info/matterport-info.component';
import { ExpedienteParaOferta, ArchivoRow, OfertaForm, nombreServicio } from '../../models';
import { ServicioCompleto } from '../../data/servicio.repository';
import { ServicioOpcion, ServicioSelectorComponent } from '../../shared/ui/servicio-selector/servicio-selector.component';
import { CampoExtra, CamposFaltantesComponent, listaEstable } from '../../shared/ui/campos-faltantes/campos-faltantes.component';
import { VideoExpedienteComponent } from '../../shared/ui/presentacion-videos/video-expediente.component';

@Component({
    selector: 'app-make-offer',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [FormsModule, TranslatePipe, DecimalPipe, MatterportInfoComponent, ServicioSelectorComponent, CamposFaltantesComponent, VideoExpedienteComponent],
    templateUrl: './make-offer.component.html',
    styleUrl: './make-offer.component.css'
})
export class MakeOfferComponent implements OnInit {
  private auth              = inject(AuthSupabaseService);
  private sanitizer         = inject(DomSanitizer);
  private translate         = inject(TranslateService);
  private expedienteService = inject(ExpedienteService);
  private archivoService    = inject(ArchivoService);
  private ofertaService     = inject(OfertaService);
  private matterportService = inject(MatterportService);
  private route             = inject(ActivatedRoute);
  private router            = inject(Router);

  user     = toSignal(this.auth.user$);
  detalle  = signal<ExpedienteParaOferta | null>(null);

  private currentLang = toSignal(
    this.translate.onLangChange.pipe(map(e => e.lang)),
    { initialValue: this.translate.currentLang || 'fr' },
  );

  /** Todos los servicios del expediente, el principal primero. */
  servicios = signal<ServicioCompleto[]>([]);
  /** Con un solo servicio no hay nada que elegir: la oferta lo cubre. */
  multiServicio = computed(() => this.servicios().length > 1);

  opcionesServicio = computed<ServicioOpcion[]>(() => {
    const lang = this.currentLang();
    return this.servicios().map(s => ({
      id:          s.id,
      codigo:      s.codigo ?? '',
      nombre:      nombreServicio(s, lang),
      descripcion: '',
    }));
  });

  /** Servicios a los que se presenta la oferta. Una nueva empieza sin ninguno. */
  servicioIdsOferta = signal<number[]>([]);
  /** Se intentó enviar: el selector de servicios muestra su error. */
  intentado = signal(false);
  /** Envíos con campos sin completar: cada uno trae el resumen de lo que falta. */
  intentos  = signal(0);
  private faltantesEstables = listaEstable();
  cargando = signal(true);
  errorMsg = signal('');

  // Ficha de la propiedad escaneada (Matterport), solo lectura.
  matterportModelos = signal<MatterportModelo[]>([]);

  // Archivos del expediente (solo lectura)
  fotos      = signal<ArchivoRow[]>([]);
  documentos = signal<ArchivoRow[]>([]);

  // Formulario de oferta
  precio: number | null          = null;
  plazoMin: number | null        = null;
  plazoMax: number | null        = null;
  garantiaAnos: number | null    = null;
  fechaInicio                    = '';
  descripcion                    = '';

  // Contrato del constructor con el cliente: un PDF, obligatorio. Al guardar
  // sustituye al que hubiera.
  contratoNuevo = signal<File | null>(null);

  // Otros documentos PDF de la oferta (varios, opcionales).
  documentosOferta = signal<File[]>([]);

  // Archivos ya guardados (modo edición): el contrato llega el primero.
  documentosActuales = signal<ArchivoRow[]>([]);
  contratoActual     = computed(() => this.documentosActuales().find(d => d.es_contrato) ?? null);
  otrosActuales      = computed(() => this.documentosActuales().filter(d => !d.es_contrato));
  /** Hay contrato guardado o elegido para subir. */
  tieneContrato      = computed(() => !!this.contratoActual() || !!this.contratoNuevo());

  dragContrato  = signal(false);
  dragDocs      = signal(false);
  eliminandoDoc = signal<string | null>(null);

  ofertaId = signal<string | null>(null);
  enviada  = signal(false);

  enviando   = signal(false);
  exitoMsg   = signal('');
  errorEnvio = signal('');

  fotoAmpliada = signal<string | null>(null);
  tabMedia     = signal<'fotos' | 'tour' | 'docs'>('tour');

  protected expedienteId = '';

  /** 5 pasos; 6 si el expediente tiene varios servicios y hay que elegirlos. */
  get totalSteps(): number {
    return this.multiServicio() ? 6 : 5;
  }

  get pasos(): number[] {
    return Array.from({ length: this.totalSteps }, (_, i) => i + 1);
  }

  get serviciosOfertaInvalidos(): boolean {
    return this.multiServicio() && this.servicioIdsOferta().length === 0;
  }

  get completedSteps(): number {
    let n = 0;
    if (this.multiServicio() && this.servicioIdsOferta().length) n++;
    if (this.precio && this.precio > 0) n++;
    if (this.plazoMin && this.plazoMin > 0 && this.plazoMax && this.plazoMax >= (this.plazoMin ?? 0)) n++;
    if (this.fechaInicio) n++;
    if (this.descripcion.trim()) n++;
    if (this.tieneContrato()) n++;
    return n;
  }

  /**
   * Lo que falta para enviar, con las mismas reglas que `formularioCompleto`.
   * Los campos son `ngModel`, no un FormGroup: el resumen recibe la lista hecha.
   */
  get faltantes(): CampoExtra[] {
    const l: CampoExtra[] = [];
    if (this.serviciosOfertaInvalidos) l.push({ etiqueta: 'offer_services.label', destino: 'mo-oferta-servicios-label' });
    if (!this.precio) l.push({ etiqueta: 'make_offer.total_price', destino: 'mo-precio' });
    else if (this.precio < 0) l.push({ etiqueta: 'make_offer.total_price', destino: 'mo-precio', motivo: 'missing_fields.reason_range' });
    if (!this.plazoMin) l.push({ etiqueta: 'make_offer.min_deadline', destino: 'mo-plazo-min' });
    else if (this.plazoMin < 0) l.push({ etiqueta: 'make_offer.min_deadline', destino: 'mo-plazo-min', motivo: 'missing_fields.reason_range' });
    if (!this.plazoMax) l.push({ etiqueta: 'make_offer.max_deadline', destino: 'mo-plazo-max' });
    else if (this.plazoMin && this.plazoMax < this.plazoMin) l.push({ etiqueta: 'make_offer.max_deadline', destino: 'mo-plazo-max', motivo: 'missing_fields.reason_below_min' });
    if (!this.fechaInicio) l.push({ etiqueta: 'make_offer.start_date', destino: 'mo-fecha-inicio' });
    if (!this.descripcion.trim()) l.push({ etiqueta: 'make_offer.approach_desc', destino: 'mo-descripcion' });
    // También al editar: las ofertas anteriores a este campo deben adjuntarlo.
    if (!this.tieneContrato()) l.push({ etiqueta: 'make_offer.contract', destino: 'mo-contrato' });
    return this.faltantesEstables(l);
  }

  get formularioCompleto(): boolean {
    return !!(
      !this.serviciosOfertaInvalidos &&
      this.precio && this.precio > 0 &&
      this.plazoMin && this.plazoMin > 0 &&
      this.plazoMax && this.plazoMax >= (this.plazoMin ?? 0) &&
      this.fechaInicio &&
      this.descripcion.trim() &&
      this.tieneContrato()
    );
  }

  async ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (!id) { this.cargando.set(false); return; }
    this.expedienteId = id;
    this.cargarMatterport();

    const userId = this.user()?.id;

    try {
      const [detalle, archivosExpediente, ofertaExistente, servicios] = await Promise.all([
        this.expedienteService.getExpedienteParaOferta(id),
        this.archivoService.listarPorExpediente(id),
        userId ? this.ofertaService.getOfertaPorExpediente(id, userId) : Promise.resolve(null),
        // Sin la lista, la pantalla se comporta como con un solo servicio.
        this.expedienteService.getServiciosCompletos(id).catch(e => {
          console.error('[MakeOffer] servicios:', e?.message ?? e);
          return [] as ServicioCompleto[];
        }),
      ]);
      this.detalle.set(detalle);
      this.servicios.set(servicios);
      this.fotos.set(archivosExpediente.fotos);
      this.documentos.set(archivosExpediente.documentos);

      if (ofertaExistente) {
        this.ofertaId.set(ofertaExistente.id);
        this.servicioIdsOferta.set(ofertaExistente.servicio_ids ?? []);
        this.precio       = ofertaExistente.precio;
        this.plazoMin     = ofertaExistente.plazo_semanas_min;
        this.plazoMax     = ofertaExistente.plazo_semanas_max;
        this.garantiaAnos = ofertaExistente.garantia_anos;
        this.fechaInicio  = ofertaExistente.fecha_inicio;
        this.descripcion  = ofertaExistente.descripcion;

        const ofertaArchivos = await this.archivoService.cargarPorOferta(ofertaExistente.id);
        this.documentosActuales.set(ofertaArchivos.documentos);
      }
    } catch (e: any) {
      console.error('[MakeOffer]', e.message);
      this.errorMsg.set(e.message);
    } finally {
      this.cargando.set(false);
    }
  }

  /** Ficha Matterport del expediente. Un fallo aquí no debe tumbar la página. */
  private async cargarMatterport() {
    try {
      this.matterportModelos.set(await this.matterportService.getPorExpediente(this.expedienteId));
    } catch (e: any) {
      console.error('[MakeOffer] matterport:', e.message);
    }
  }

  // ── Contrato: un solo PDF, clic o arrastre ─────────────────────────────────
  onContrato(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.elegirContrato(files);
  }

  onDragOverContrato(e: DragEvent) { e.preventDefault(); this.dragContrato.set(true); }
  onDragLeaveContrato()            { this.dragContrato.set(false); }
  onDropContrato(e: DragEvent) {
    e.preventDefault();
    this.dragContrato.set(false);
    this.elegirContrato(Array.from(e.dataTransfer?.files ?? []));
  }

  private elegirContrato(files: File[]) {
    if (!files.length) return;
    this.errorEnvio.set('');
    if (files.length > 1) { this.errorEnvio.set('make_offer.err_contract_one'); return; }
    const err = this.validarDocumento(files[0]);
    if (err) { this.errorEnvio.set(err); return; }
    this.contratoNuevo.set(files[0]);
  }

  quitarContratoPendiente() {
    this.contratoNuevo.set(null);
  }

  onDocumentos(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    this.encolarDocumentos(files);
  }

  // ── Arrastrar y soltar documentos ──────────────────────────────────────────
  onDragOverDocs(e: DragEvent) { e.preventDefault(); this.dragDocs.set(true); }
  onDragLeaveDocs()            { this.dragDocs.set(false); }
  onDropDocs(e: DragEvent) {
    e.preventDefault();
    this.dragDocs.set(false);
    this.encolarDocumentos(Array.from(e.dataTransfer?.files ?? []));
  }

  /**
   * El `accept` del input no filtra lo que se suelta, así que el tipo se valida
   * aquí para ambos caminos. Este campo admite sólo PDF.
   */
  private validarDocumento(file: File): string | null {
    const esPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!esPdf)                                     return 'validation.file_type';
    if (file.size > FILE_LIMITS.DOCUMENTO.maxBytes) return 'validation.file_size';
    return null;
  }

  private encolarDocumentos(files: File[]) {
    if (!files.length) return;
    this.errorEnvio.set('');
    for (const file of files) {
      const err = this.validarDocumento(file);
      if (err) { this.errorEnvio.set(err); return; }
    }
    this.documentosOferta.update(lista => [...lista, ...files]);
  }

  quitarDocumentoPendiente(indice: number) {
    this.documentosOferta.update(lista => lista.filter((_, i) => i !== indice));
  }

  async eliminarDocumentoGuardado(archivo: ArchivoRow) {
    if (this.eliminandoDoc()) return;
    this.eliminandoDoc.set(archivo.id);
    this.errorEnvio.set('');
    try {
      await this.archivoService.eliminar(archivo);
      this.documentosActuales.update(lista => lista.filter(a => a.id !== archivo.id));
    } catch (e: any) {
      this.errorEnvio.set(e.message);
    } finally {
      this.eliminandoDoc.set(null);
    }
  }

  async enviarOferta() {
    this.errorEnvio.set('');
    this.exitoMsg.set('');
    this.intentado.set(true);

    // Todo lo que falta, de una vez, en el resumen bajo el botón.
    if (this.faltantes.length) {
      this.intentos.update(n => n + 1);
      return;
    }

    if (this.serviciosOfertaInvalidos) {
      this.errorEnvio.set('service_selector.required');
      return;
    }
    if (!this.precio || this.precio <= 0) {
      this.errorEnvio.set('make_offer.err_price');
      return;
    }
    if (!this.plazoMin || this.plazoMin <= 0) {
      this.errorEnvio.set('make_offer.err_plazo_min');
      return;
    }
    if (!this.plazoMax || this.plazoMax < this.plazoMin) {
      this.errorEnvio.set('make_offer.err_plazo_max');
      return;
    }
    if (!this.fechaInicio) {
      this.errorEnvio.set('make_offer.err_date');
      return;
    }
    if (!this.descripcion.trim()) {
      this.errorEnvio.set('make_offer.err_desc');
      return;
    }

    const esNueva  = !this.ofertaId();
    const docs     = this.documentosOferta();
    const contrato = this.contratoNuevo();
    if (!this.tieneContrato()) {
      this.errorEnvio.set('make_offer.err_contract');
      return;
    }

    const userId = this.user()?.id;
    if (!userId) { this.errorEnvio.set('make_offer.err_session'); return; }

    const form: OfertaForm = {
      precio:            this.precio,
      plazo_semanas_min: this.plazoMin,
      plazo_semanas_max: this.plazoMax,
      garantia_anos:     this.garantiaAnos,
      fecha_inicio:      this.fechaInicio,
      descripcion:       this.descripcion.trim(),
      // Con un solo servicio no se envía: el alta lo asigna y la edición no lo toca.
      ...(this.multiServicio() ? { servicio_ids: this.servicioIdsOferta() } : {}),
    };

    this.enviando.set(true);
    try {
      if (esNueva) {
        // `tieneContrato` sin oferta guardada: el contrato es el elegido.
        const nuevaId = await this.ofertaService.enviar(
          this.expedienteId,
          userId,
          form,
          contrato!,
          docs,
          null,
        );
        this.enviada.set(true);
        this.exitoMsg.set('make_offer.success_sent');
        // Lo subido pasa a «guardado»: sin esto, el contrato seguía pintado
        // como pendiente, con una ✕ que no lo quitaba del servidor.
        try {
          await this.recargarArchivosOferta(nuevaId);
        } catch (e: any) {
          console.error('[MakeOffer] recargar archivos:', e?.message ?? e);
        }
      } else {
        const ofertaId = this.ofertaId()!;
        await this.ofertaService.actualizar(ofertaId, userId, form, null);
        if (contrato) {
          await this.ofertaService.guardarContrato(ofertaId, userId, contrato);
        }
        if (docs.length) {
          await this.ofertaService.agregarDocumentos(ofertaId, userId, docs);
        }
        if (contrato || docs.length) {
          await this.recargarArchivosOferta(ofertaId);
        }
        this.exitoMsg.set('make_offer.success_updated');
      }
    } catch (e: any) {
      console.error('[MakeOffer] guardar:', e.message);
      this.errorEnvio.set(e.message);
      if (esNueva) await this.pasarAEdicionTrasFallo(userId);
    } finally {
      this.enviando.set(false);
    }
  }

  private async recargarArchivosOferta(ofertaId: string) {
    const ofertaArchivos = await this.archivoService.cargarPorOferta(ofertaId);
    this.documentosActuales.set(ofertaArchivos.documentos);
    this.contratoNuevo.set(null);
    this.documentosOferta.set([]);
  }

  /**
   * La oferta se crea antes que sus archivos: si falló una subida, ya existe.
   * Se pasa a modo edición con lo que sí se guardó, para no crear otra al
   * reintentar; lo que falte (el contrato, p. ej.) vuelve a pedirse.
   */
  private async pasarAEdicionTrasFallo(userId: string) {
    try {
      const creada = await this.ofertaService.getOfertaPorExpediente(this.expedienteId, userId);
      if (!creada) return;
      this.ofertaId.set(creada.id);
      await this.recargarArchivosOferta(creada.id);
    } catch (e: any) {
      console.error('[MakeOffer] recuperar oferta:', e?.message ?? e);
    }
  }

  publicUrl(storagePath: string): string {
    return this.archivoService.publicUrl(storagePath);
  }

  verArchivo(archivo: ArchivoRow) {
    window.open(this.publicUrl(archivo.url_storage), '_blank');
  }

  servicioNombre(): string {
    const d = this.detalle();
    if (!d) return '';
    const lang = this.translate.currentLang;
    if (lang === 'en') return d.servicio_nombre_en || d.servicio_nombre;
    if (lang === 'fr') return d.servicio_nombre_fr || d.servicio_nombre;
    return d.servicio_nombre;
  }

  /** Nombres de todos los servicios del expediente; el principal primero. */
  serviciosNombres(): { id: number; nombre: string }[] {
    return this.opcionesServicio().map(o => ({ id: o.id, nombre: o.nombre }));
  }

  serviciosTexto(): string {
    return this.serviciosNombres().map(s => s.nombre).join(' · ');
  }

  servicioDescripcion(): string {
    const d = this.detalle();
    if (!d) return '';
    const lang = this.translate.currentLang;
    if (lang === 'en') return d.servicio_descripcion_en || d.servicio_descripcion;
    if (lang === 'fr') return d.servicio_descripcion_fr || d.servicio_descripcion;
    return d.servicio_descripcion;
  }

  get urlsTour(): string[] {
    const raw = this.detalle()?.url_tour ?? null;
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((u): u is string => typeof u === 'string' && !!u);
    } catch {}
    return [raw];
  }

  getSafeUrl(url: string): SafeResourceUrl {
    return this.sanitizer.bypassSecurityTrustResourceUrl(url);
  }

  abrirFoto(archivo: ArchivoRow) {
    this.fotoAmpliada.set(this.publicUrl(archivo.url_storage));
  }

  cerrarFoto() {
    this.fotoAmpliada.set(null);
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
    if (!valor || !valor.includes('T')) return '—';
    const time = valor.split('T')[1]?.slice(0, 5);
    return time ?? '—';
  }

  formatTamano(bytes: number): string {
    if (bytes < 1_024)     return `${bytes} B`;
    if (bytes < 1_048_576) return `${(bytes / 1_024).toFixed(1)} KB`;
    return `${(bytes / 1_048_576).toFixed(1)} MB`;
  }

  verMisOfertas() {
    this.router.navigate(['/builder/my-offers']);
  }

  volver() {
    this.router.navigate(['/builder/available-files']);
  }
}
