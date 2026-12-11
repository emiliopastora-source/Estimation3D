import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, OnInit, ViewEncapsulation,
  afterNextRender, computed, inject, signal, viewChild,
} from '@angular/core';
import { DOCUMENT, ViewportScroller } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { PROVINCIAS_CANADA, SERVICIOS_FALLBACK, Servicio } from '../models';
import { AuthSupabaseService } from '../services/auth-supabase.service';
import { EdgeErrorService } from '../services/edge-error.service';
import { Lang, LangService } from '../services/lang.service';
import { SolicitudLandingService } from '../services/solicitud-landing.service';
import { mobileMenu } from '../public-site/mobile-menu';
import { scrollOnArrival } from '../public-site/scroll-on-arrival';
import { CAMPOS_FALTANTES } from '../shared/ui/campos-faltantes/campos-faltantes.component';
import {
  BENEFITS, EMAIL, FAQ, HERO_CHIPS, LANDING_SERVICES, LANG_NAMES, MEASURES, MEDIA,
  PHONE, PROPERTY_TYPES, PRO_FEATURES, STEPS,
} from './landing.data';

/** Código postal canadiense: A1A 1A1 (con espacio, guion o nada). */
const CA_POSTAL_RE = /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/;

/** Fragmento con el que Le Journal y Entrepreneurs abren el formulario de la landing. */
const FORM_FRAGMENT = 'dossier';

/** Antigua sección de la landing; hoy es la página /mentions-legales. */
const LEGAL_FRAGMENT = 'mentions-legales';

@Component({
  selector: 'app-landing-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Encapsulación emulada: la paleta y las tipografías de la landing no salen
  // de este componente ni chocan con Bootstrap ni con el design system de la app.
  encapsulation: ViewEncapsulation.Emulated,
  imports: [RouterLink, TranslatePipe, ReactiveFormsModule, ...CAMPOS_FALTANTES],
  templateUrl: './landing-page.component.html',
  // La base común (tokens, cabecera, pie, botones, campos) va primero: la
  // landing la completa y, donde hace falta, la sobrescribe.
  styleUrls: ['../public-site/styles/accueil-base.css', './landing-page.component.css'],
  host: { class: 'e3-home e3-accueil' },
})
export class LandingPageComponent implements OnInit {
  private host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;
  private document = inject(DOCUMENT);
  private destroyRef = inject(DestroyRef);
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  private viewportScroller = inject(ViewportScroller);
  private fb = inject(FormBuilder);
  private auth = inject(AuthSupabaseService);
  private solicitudes = inject(SolicitudLandingService);
  private edgeErrors = inject(EdgeErrorService);

  readonly lang = inject(LangService);
  readonly langs = this.lang.langs;
  readonly langNames = LANG_NAMES;
  /** Menú de la cabecera por debajo de 1360 px. */
  readonly menu = mobileMenu();

  // ── Datos estructurales ───────────────────────────────────────────────────
  readonly media = MEDIA;
  readonly phone = PHONE;
  readonly email = EMAIL;
  readonly landingServices = LANDING_SERVICES;
  readonly heroChips = HERO_CHIPS;
  readonly steps = STEPS;
  readonly benefits = BENEFITS;
  readonly proFeatures = PRO_FEATURES;
  readonly faq = FAQ;
  readonly measures = MEASURES;
  readonly propertyTypes = PROPERTY_TYPES;
  readonly provincesCanada = PROVINCIAS_CANADA;

  // ── Servicios activos ─────────────────────────────────────────────────────
  // La lista del formulario sale de la tabla `servicio`, no de una constante:
  // lo que la landing ofrece tiene que ser exactamente lo que la aplicación
  // sabe estimar.
  private serviciosRaw = signal<Servicio[]>([]);
  readonly loadingServices = signal(true);
  /** Servicio pedido desde un botón mientras la lista aún cargaba. */
  private pendingCodigo: string | null = null;

  /** Servicios activos con el nombre ya resuelto al idioma en curso. */
  readonly services = computed(() => {
    const l = this.lang.current();
    return this.serviciosRaw().map(s => ({
      id: s.id,
      nombre:
        l === 'en' ? (s.nombre_en || s.nombre_fr || s.nombre_es)
      : l === 'es' ? (s.nombre_es || s.nombre_fr)
      :              (s.nombre_fr || s.nombre_es),
    }));
  });

  // ── Formulario «Demander une visite 3D» ───────────────────────────────────
  readonly form = this.fb.nonNullable.group({
    prenom: ['', Validators.required],
    nom: ['', Validators.required],
    telephone: ['', Validators.required],
    courriel: ['', [Validators.required, Validators.email]],
    typePropriete: ['', Validators.required],
    // Dirección canadiense, mismo desglose que "Localisation" de client/file/create.
    // Sólo el número de unidad es opcional: no todas las propiedades tienen uno.
    adresse: this.fb.nonNullable.group({
      numero_unidad: [''],
      calle: ['', Validators.required],
      ciudad: ['', Validators.required],
      provincia_ca: ['QC', Validators.required],
      codigo_postal: ['', [Validators.required, Validators.pattern(CA_POSTAL_RE)]],
    }),
    // Un solo servicio por dossier. Las altas internas admiten varios
    // (expediente_servicio); este formulario público sigue con uno.
    servicioId: this.fb.control<number | null>(null, Validators.required),
    description: [''],
  });

  /** Marca los campos con error sólo después del primer intento de envío. */
  readonly submitted = signal(false);
  /** Envíos con campos sin completar: cada uno trae el resumen de lo que falta. */
  readonly intentos = signal(0);
  readonly sent = signal(false);
  readonly sending = signal(false);
  /** Clave i18n del último fallo del envío; vacía mientras no haya error. */
  readonly sendError = signal('');

  private visitDialog = viewChild.required<ElementRef<HTMLDialogElement>>('visitDialog');
  /** El clic que cierra el diálogo tiene que empezar y acabar sobre el fondo. */
  private pressOnBackdrop = false;

  // ── Hero: la foto del técnico se abre en el modelo 3D ─────────────────────
  readonly scanPhase = signal<'photo' | '3d'>('photo');
  readonly scanPaused = signal(false);
  /** El modelo 3D ya se abrió una vez: volver a la foto lo cierra animado. */
  readonly scanRevealed = signal(false);
  private scanVideo = viewChild<ElementRef<HTMLVideoElement>>('scanVideo');
  private exampleVideo = viewChild<ElementRef<HTMLVideoElement>>('exampleVideo');
  private scanTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    // El scroll a un ancla que hace el router (`/#processus` desde Le Journal)
    // no respeta `scroll-margin-top`: sin este desfase, la cabecera fija tapa
    // el comienzo de la sección. Se restablece al salir de la landing.
    this.viewportScroller.setOffset(() => [0, this.headerHeight()]);
    this.destroyRef.onDestroy(() => this.viewportScroller.setOffset([0, 0]));
    scrollOnArrival();

    afterNextRender(() => {
      this.startScan();
      this.watchExampleVideo();
      // Le Journal y Entrepreneurs enlazan a `/#dossier` para abrir el formulario.
      this.route.fragment
        .pipe(takeUntilDestroyed(this.destroyRef))
        .subscribe(f => {
          if (f === FORM_FRAGMENT) this.openVisit();
          // Los enlaces viejos a la sección llevan ahora a su página.
          else if (f === LEGAL_FRAGMENT) void this.router.navigate(['/mentions-legales'], { replaceUrl: true });
        });
    });

    this.destroyRef.onDestroy(() => {
      clearTimeout(this.scanTimer);
      this.lockScroll(false);
    });
  }

  ngOnInit(): void {
    void this.cargarServicios();
  }

  /**
   * Servicios activos ordenados por código. La tabla `servicio` es de lectura
   * abierta, así que la landing puede consultarla sin sesión; si la consulta
   * falla o vuelve vacía se cae al catálogo local para no dejar el selector mudo.
   */
  private async cargarServicios(): Promise<void> {
    const { data, error } = await this.auth.client
      .from('servicio')
      .select('id, codigo, nombre_fr, nombre_en, nombre_es')
      .eq('activo', true)
      .order('codigo');

    if (error) console.error('servicio table error:', error.message);
    this.serviciosRaw.set(data?.length ? (data as unknown as Servicio[]) : SERVICIOS_FALLBACK);
    this.loadingServices.set(false);

    if (this.pendingCodigo) {
      this.preselect(this.pendingCodigo);
      this.pendingCodigo = null;
    }
  }

  // ── Navegación ────────────────────────────────────────────────────────────

  setLang(l: Lang): void { this.lang.set(l); }

  onLangChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as Lang;
    if (this.langs.includes(value)) this.setLang(value);
  }

  /** Desplazamiento suave a una sección de la propia landing. */
  goTo(id: string, event?: Event): void {
    event?.preventDefault();
    const el = this.host.querySelector<HTMLElement>('#' + id);
    if (!el) return;
    el.scrollIntoView({ behavior: this.reducedMotion() ? 'auto' : 'smooth', block: 'start' });
  }

  /**
   * Vuelve al principio de la landing. Hace falta además del `routerLink="/"`:
   * al estar ya en `/` el router ignora la navegación y el scroll no se movería.
   */
  goTop(event?: Event): void {
    event?.preventDefault();
    window.scrollTo({ top: 0, behavior: this.reducedMotion() ? 'auto' : 'smooth' });
  }

  // ── Diálogo del formulario ────────────────────────────────────────────────

  /** Abre el formulario; con `codigo`, deja elegido ese servicio de la tabla `servicio`. */
  openVisit(codigo?: string): void {
    if (codigo && !this.sent()) this.preselect(codigo);
    const dialog = this.visitDialog().nativeElement;
    if (dialog.open) return;
    dialog.showModal();
    this.lockScroll(true);
  }

  closeVisit(): void {
    this.visitDialog().nativeElement.close();
  }

  /** `close` del <dialog>: llega igual con el botón, con Escape o con el fondo. */
  onDialogClosed(): void {
    this.lockScroll(false);
  }

  onDialogPress(event: MouseEvent): void {
    this.pressOnBackdrop = event.target === event.currentTarget;
  }

  onDialogClick(event: MouseEvent): void {
    if (this.pressOnBackdrop && event.target === event.currentTarget) this.closeVisit();
    this.pressOnBackdrop = false;
  }

  private preselect(codigo: string): void {
    if (this.loadingServices()) {
      this.pendingCodigo = codigo;
      return;
    }
    const servicio = this.serviciosRaw().find(s => s.codigo === codigo);
    if (servicio) this.form.controls.servicioId.setValue(servicio.id);
  }

  /** <dialog> no bloquea el scroll del documento por sí solo. */
  private lockScroll(lock: boolean): void {
    this.document.documentElement.style.overflow = lock ? 'hidden' : '';
  }

  // ── Formulario ────────────────────────────────────────────────────────────

  /** Igual que `invalid()` pero para los campos del subgrupo de dirección. */
  invalidAddr(name: keyof typeof this.form.controls.adresse.controls): boolean {
    const c = this.form.controls.adresse.controls[name];
    return c.invalid && (c.touched || this.submitted());
  }

  /** true cuando hay que pintar el campo en rojo. */
  invalid(name: keyof typeof this.form.controls): boolean {
    const c = this.form.controls[name];
    return c.invalid && (c.touched || this.submitted());
  }

  /**
   * Manda la solicitud a `crear-dossier-landing`: esa función da de alta al
   * cliente (o actualiza sus datos si el correo ya existe), abre el expediente
   * y escribe al cliente y al buzón interno. Aquí sólo se transporta el
   * formulario y se refleja el resultado.
   */
  async submit(): Promise<void> {
    this.submitted.set(true);
    if (this.form.invalid) {
      this.form.markAllAsTouched();
      // El resumen junto al botón dice qué falta y lleva a cada campo.
      this.intentos.update(n => n + 1);
      return;
    }
    if (this.sending()) return;

    this.sending.set(true);
    this.sendError.set('');

    const v = this.form.getRawValue();
    try {
      await this.solicitudes.crear({
        prenom:        v.prenom,
        nom:           v.nom,
        telephone:     v.telephone,
        courriel:      v.courriel,
        typePropriete: v.typePropriete,
        servicioId:    v.servicioId!,
        adresse:       v.adresse,
        description:   v.description ?? '',
        idioma:        this.lang.current(),
      });
      this.sent.set(true);
    } catch (e) {
      console.error('[landing] crear-dossier-landing:', e);
      this.sendError.set(this.edgeErrors.clave(e, 'landing.form.send_error'));
    } finally {
      this.sending.set(false);
    }
  }

  // ── Hero: foto → modelo 3D → foto ─────────────────────────────────────────
  // La foto queda fija; el vídeo del modelo 3D se descubre con una máscara
  // radial desde la cámara (CSS, clase `is-3d`), corre una vez y, al terminar,
  // se vuelve a la foto para empezar de nuevo.

  toggleScan(): void {
    if (this.scanPaused()) {
      this.scanPaused.set(false);
      const video = this.scanVideo()?.nativeElement;
      if (this.scanPhase() === '3d' && video) {
        if (video.ended) this.onScanEnded();
        else this.play(video);
      } else {
        this.scheduleReveal(600);
      }
    } else {
      clearTimeout(this.scanTimer);
      this.scanVideo()?.nativeElement.pause();
      this.scanPaused.set(true);
    }
  }

  onScanEnded(): void {
    clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => {
      if (this.scanPaused()) return;
      this.scanPhase.set('photo');
      this.scheduleReveal(1500);
    }, 1200);
  }

  private startScan(): void {
    const video = this.scanVideo()?.nativeElement;
    if (video) video.muted = true;
    if (this.reducedMotion()) {
      this.scanPaused.set(true);
      return;
    }
    this.scheduleReveal(150);
  }

  private scheduleReveal(ms: number): void {
    clearTimeout(this.scanTimer);
    this.scanTimer = setTimeout(() => this.reveal(), ms);
  }

  private reveal(): void {
    if (this.scanPaused()) return;
    const video = this.scanVideo()?.nativeElement;
    if (!video || video.readyState < 2) {
      this.scheduleReveal(200);
      return;
    }
    try { video.currentTime = 0; } catch { /* aún sin metadatos */ }
    this.play(video);
    this.scanPhase.set('3d');
    this.scanRevealed.set(true);
  }

  /**
   * El vídeo de ejemplo sólo se descarga y corre cuando entra en pantalla, y
   * se detiene al salir. Si el usuario lo pausa con los controles, no vuelve a
   * arrancar solo. Con movimiento reducido no arranca nunca solo.
   */
  private watchExampleVideo(): void {
    const video = this.exampleVideo()?.nativeElement;
    if (!video || this.reducedMotion() || typeof IntersectionObserver === 'undefined') return;
    video.muted = true;
    let pausedByUs = false;
    let pausedByUser = false;
    video.addEventListener('pause', () => {
      if (pausedByUs) pausedByUs = false;
      else pausedByUser = true;
    });
    video.addEventListener('play', () => { pausedByUser = false; });
    const io = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        if (!pausedByUser) this.play(video);
      } else if (!video.paused) {
        pausedByUs = true;
        video.pause();
      }
    }, { threshold: 0.35 });
    io.observe(video);
    this.destroyRef.onDestroy(() => io.disconnect());
  }

  private play(video: HTMLVideoElement): void {
    video.play().catch(() => { /* autoplay bloqueado: el usuario tiene los controles */ });
  }

  private headerHeight(): number {
    return this.host.querySelector('.hdr')?.getBoundingClientRect().height ?? 0;
  }

  private reducedMotion(): boolean {
    return matchMedia('(prefers-reduced-motion: reduce)').matches;
  }
}
