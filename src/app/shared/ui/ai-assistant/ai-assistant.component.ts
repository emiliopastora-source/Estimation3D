import {
  ChangeDetectionStrategy,
  Component,
  OnDestroy,
  OnInit,
  computed,
  effect,
  inject,
  input,
  signal,
  viewChild,
  ElementRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { AuthSupabaseService } from '../../../services/auth-supabase.service';
import { EdgeErrorService } from '../../../services/edge-error.service';
import { ExpedienteRepository, OfertaRepository } from '../../../data';
import {
  AccionAsistente,
  AsistenteIaService,
  ChatMensaje,
  EnlaceAsistente,
} from '../../../services/asistente-ia.service';

interface ExpedienteOpcion {
  id:     string;
  numero: string;
  estado: string;
}

interface BurbujaError {
  role:    'error';
  content: string;
}

/** Respuesta del agente: el texto más lo que hizo (enlaces y acciones). */
interface BurbujaAsistente extends ChatMensaje {
  role:      'assistant';
  enlaces?:  EnlaceAsistente[];
  acciones?: AccionAsistente[];
}

type Burbuja = ChatMensaje | BurbujaAsistente | BurbujaError;

/** Estado local de una tarjeta de acción tras pulsar Confirmar o Descartar. */
interface DecisionAccion {
  estado:   'enviando' | 'hecha' | 'descartada' | 'error';
  mensaje?: string;
  enlaces?: EnlaceAsistente[];
}

/** Instrucción sugerida al agente. `rellenar`: se copia al cuadro para completarla. */
interface Instruccion { clave: string; rellenar?: boolean }

/** Reconocimiento de voz del navegador (Chrome/Edge/Safari lo exponen con prefijo). */
type Reconocedor = {
  lang: string; interimResults: boolean; continuous: boolean;
  onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null;
  start(): void; stop(): void;
};
const SR: (new () => Reconocedor) | null =
  typeof window !== 'undefined'
    ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition ?? null)
    : null;
const LOCALE_VOZ: Record<string, string> = { es: 'es-ES', en: 'en-CA', fr: 'fr-CA' };

/**
 * Asistente IA — chat contextual por expediente, consciente del rol.
 *
 * Compartido por las cuatro variantes de rol (cliente, estimador, constructor,
 * administrador). Cada wrapper de rol le pasa su `rol` vía `input()`; si no se
 * pasa, se detecta desde el perfil. El rol determina qué expedientes se
 * consultan, las preguntas frecuentes sugeridas y la presentación (eyebrow,
 * tagline, intro).
 */
@Component({
    selector: 'app-ai-assistant',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [TranslatePipe, FormsModule, RouterLink, NgTemplateOutlet],
    templateUrl: './ai-assistant.component.html',
    styleUrl: './ai-assistant.component.css'
})
export class AiAssistantComponent implements OnInit, OnDestroy {
  private auth      = inject(AuthSupabaseService);
  private expRepo   = inject(ExpedienteRepository);
  private ofertaRepo = inject(OfertaRepository);
  private asistente = inject(AsistenteIaService);
  private translate = inject(TranslateService);
  private edgeErr   = inject(EdgeErrorService);

  /** Rol forzado por el wrapper de la ruta. Si es null, se detecta del perfil. */
  rolForzado = input<string | null>(null);

  private user = toSignal(this.auth.user$);
  private scrollRef = viewChild<ElementRef<HTMLElement>>('scroller');

  expedientes  = signal<ExpedienteOpcion[]>([]);
  seleccionado = signal<string | null>(null);
  mensajes     = signal<Burbuja[]>([]);
  enviando     = signal(false);
  cargando     = signal(true);
  borrador     = signal('');
  rol          = signal<string>('cliente');

  // Eyebrow / tagline / intro adaptados al rol.
  eyebrowKey   = computed(() => `role.${this.rol()}`);
  taglineKey   = computed(() => `ai_assistant.tagline_${this.rol()}`);
  introLeadKey = computed(() => `ai_assistant.intro_lead_${this.rol()}`);

  // Preguntas frecuentes sugeridas (claves i18n) según el rol.
  private readonly FAQS_POR_ROL: Record<string, string[]> = {
    cliente: [
      'ai_assistant.faq_recomienda',
      'ai_assistant.faq_riesgos',
      'ai_assistant.faq_fin',
      'ai_assistant.faq_ahorro',
      'ai_assistant.faq_rechazo',
      'ai_assistant.faq_garantia',
    ],
    estimador: [
      'ai_assistant.faq_est_diagnostico',
      'ai_assistant.faq_est_partidas',
      'ai_assistant.faq_est_medicion',
      'ai_assistant.faq_est_riesgos',
      'ai_assistant.faq_est_adjuntos',
    ],
    constructor: [
      'ai_assistant.faq_con_alcance',
      'ai_assistant.faq_con_oferta',
      'ai_assistant.faq_con_plazo',
      'ai_assistant.faq_con_riesgos',
      'ai_assistant.faq_con_adjuntos',
    ],
    administrador: [
      'ai_assistant.faq_adm_resumen',
      'ai_assistant.faq_adm_estado',
      'ai_assistant.faq_adm_ofertas',
      'ai_assistant.faq_adm_cuellos',
      'ai_assistant.faq_adm_contrato',
    ],
  };
  faqs = computed(() => this.FAQS_POR_ROL[this.rol()] ?? this.FAQS_POR_ROL['cliente']);

  // Instrucciones de agente por rol: abren, enseñan y preparan, siempre con
  // los permisos del usuario. Las que piden datos se copian al cuadro.
  private readonly INSTRUCCIONES_POR_ROL: Record<string, Instruccion[]> = {
    cliente: [
      { clave: 'ai_assistant.ins_que_falta' },
      { clave: 'ai_assistant.ins_oferta_contrato' },
    ],
    estimador: [
      { clave: 'ai_assistant.ins_que_falta' },
      { clave: 'ai_assistant.ins_asignar_firma' },
      { clave: 'ai_assistant.ins_oferta_contrato' },
    ],
    constructor: [
      { clave: 'ai_assistant.ins_que_falta' },
      { clave: 'ai_assistant.ins_reporte', rellenar: true },
    ],
    administrador: [
      { clave: 'ai_assistant.ins_abrir_numero', rellenar: true },
      { clave: 'ai_assistant.ins_oferta_contrato' },
      { clave: 'ai_assistant.ins_asignar_firma' },
    ],
  };
  instrucciones = computed(() => this.INSTRUCCIONES_POR_ROL[this.rol()] ?? this.INSTRUCCIONES_POR_ROL['cliente']);

  /** Propuestas pendientes de confirmar que siguen vigentes al recargar la página. */
  pendientes = signal<AccionAsistente[]>([]);
  /** Lo que el usuario ya decidió en cada tarjeta (id de acción → estado). */
  decisiones = signal<Record<string, DecisionAccion>>({});

  // ── Voz ───────────────────────────────────────────────────────────────────
  readonly vozDisponible = !!SR;
  escuchando = signal(false);
  private reconocedor: Reconocedor | null = null;

  // Capacidades para el estado vacío (clave icono / título / descripción).
  readonly capacidades = [
    { icon: 'bi-clipboard-data', title: 'ai_assistant.cap_analiza_title',  desc: 'ai_assistant.cap_analiza_desc' },
    { icon: 'bi-translate',      title: 'ai_assistant.cap_jargon_title',   desc: 'ai_assistant.cap_jargon_desc' },
    { icon: 'bi-shield-check',   title: 'ai_assistant.cap_riesgos_title',  desc: 'ai_assistant.cap_riesgos_desc' },
    { icon: 'bi-signpost-split', title: 'ai_assistant.cap_decide_title',   desc: 'ai_assistant.cap_decide_desc' },
  ];

  constructor() {
    // Auto-scroll al final cuando cambian los mensajes o el estado de envío
    // (nueva pregunta, indicador de escritura y respuesta).
    effect(() => {
      this.mensajes();
      this.enviando();
      // Doble rAF: espera a que Angular pinte la nueva burbuja y el layout se
      // recalcule antes de medir scrollHeight; con queueMicrotask la altura aún
      // estaba desactualizada y no bajaba hasta el final.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => this.scrollAlFondo()),
      );
    });
  }

  /** Lleva el scroll del chat al final (última pregunta / respuesta). */
  private scrollAlFondo(): void {
    const el = this.scrollRef()?.nativeElement;
    if (el) el.scrollTop = el.scrollHeight;
  }

  async ngOnInit(): Promise<void> {
    const userId = this.user()?.id;
    if (!userId) { this.cargando.set(false); return; }
    try {
      // El rol lo fija el wrapper de la ruta; si no, se lee del perfil.
      let rol = this.rolForzado();
      if (!rol) {
        const { data: perfil } = await this.auth.client
          .from('perfil').select('rol').eq('id', userId).single();
        rol = perfil?.rol ?? 'cliente';
      }
      this.rol.set(rol);

      const exps = await this.cargarExpedientesPorRol(rol, userId);
      this.expedientes.set(exps);
      const primero = exps[0]?.id ?? null;
      this.seleccionado.set(primero);
      if (primero) await this.cargarConversacion(primero);
    } finally {
      this.cargando.set(false);
    }
  }

  /** Expedientes que cada rol puede consultar con el asistente. */
  private async cargarExpedientesPorRol(rol: string, userId: string): Promise<ExpedienteOpcion[]> {
    // El constructor consulta los expedientes en los que participa (los que ha
    // ofertado / le han aceptado) más los que siguen disponibles para ofertar.
    if (rol === 'constructor') return this.cargarExpedientesConstructor(userId);

    // El estimador consulta los que tiene asignados MÁS los que estimó: al
    // reasignar un expediente, `expediente.estimador_id` cambia pero la autoría
    // de la estimación no, y el asistente debe seguir cubriendo ese trabajo.
    const raw =
      rol === 'estimador'     ? await this.expRepo.findDeEstimador(userId) :
      rol === 'administrador' ? await this.expRepo.findAll() :
                                await this.expRepo.findByClienteId(userId);
    return raw.map(e => ({ id: e.id, numero: e.numero, estado: e.estado }));
  }

  /** Expedientes ofertados por el constructor + disponibles, sin duplicados. */
  private async cargarExpedientesConstructor(constructorId: string): Promise<ExpedienteOpcion[]> {
    const [ofertadas, disponibles] = await Promise.all([
      this.ofertaRepo.findByConstructorIdConExpediente(constructorId),
      this.expRepo.findDisponibles(),
    ]);

    const porId = new Map<string, ExpedienteOpcion>();
    // Primero los propios (ofertados / aceptados); luego los disponibles nuevos.
    for (const o of ofertadas) {
      const exp = o.expediente;
      if (exp?.id) porId.set(exp.id, { id: exp.id, numero: exp.numero, estado: exp.estado ?? '' });
    }
    for (const e of disponibles) {
      if (!porId.has(e.id)) porId.set(e.id, { id: e.id, numero: e.numero, estado: e.estado });
    }
    return [...porId.values()];
  }

  // ── Selección de expediente ──────────────────────────────────────────────
  cambiarExpediente(id: string): void {
    if (id === this.seleccionado()) return;
    this.seleccionado.set(id);
    this.borrador.set('');
    this.mensajes.set([]);                 // el contexto cambia → cargar su historial
    void this.cargarConversacion(id);
  }

  /** Carga el historial persistido del expediente y sus propuestas sin confirmar. */
  private async cargarConversacion(expId: string): Promise<void> {
    this.pendientes.set([]);
    const uid = this.user()?.id;
    const [historial, pendientes] = await Promise.allSettled([
      this.asistente.cargarHistorial(expId),
      uid ? this.asistente.propuestasPendientes(expId, uid) : Promise.resolve([]),
    ]);
    // Evita carreras si el usuario cambió de expediente mientras cargaba.
    if (this.seleccionado() !== expId) return;
    // Silencioso: si falla la carga, se deja la conversación vacía.
    if (historial.status === 'fulfilled') this.mensajes.set(historial.value);
    if (pendientes.status === 'fulfilled') this.pendientes.set(pendientes.value);
  }

  /** Borra la conversación persistida del expediente activo. */
  async limpiarConversacion(): Promise<void> {
    const expId = this.seleccionado();
    if (!expId || this.enviando() || !this.hayConversacion) return;
    try {
      await this.asistente.limpiarHistorial(expId);
      this.mensajes.set([]);
    } catch {
      this.mensajes.update(m => [...m, { role: 'error', content: this.translate.instant('ai_assistant.error') }]);
    }
  }

  get hayConversacion(): boolean {
    return this.mensajes().length > 0 || this.pendientes().length > 0;
  }

  // ── Envío ─────────────────────────────────────────────────────────────────
  usarFaq(clave: string): void {
    this.enviar(this.translate.instant(clave));
  }

  usarInstruccion(i: Instruccion): void {
    const texto = this.translate.instant(i.clave);
    if (i.rellenar) {
      this.borrador.set(texto);
      queueMicrotask(() => {
        const ta = document.querySelector<HTMLTextAreaElement>('.ai-composer__input');
        ta?.focus();
        ta?.setSelectionRange(texto.length, texto.length);
      });
    } else {
      this.enviar(texto);
    }
  }

  enviarBorrador(): void {
    this.enviar(this.borrador());
  }

  async enviar(texto: string): Promise<void> {
    const pregunta = texto.trim();
    const expId = this.seleccionado();
    if (!pregunta || !expId || this.enviando()) return;

    this.borrador.set('');
    this.mensajes.update(m => [...m, { role: 'user', content: pregunta }]);
    this.enviando.set(true);

    // Historial real (sin burbujas de error) para enviar al modelo.
    const historial: ChatMensaje[] = this.mensajes()
      .filter((m): m is ChatMensaje => m.role === 'user' || m.role === 'assistant');

    try {
      const res = await this.asistente.preguntar(expId, historial, this.translate.currentLang);
      const reply = res.refusal
        ? this.translate.instant('ai_assistant.refusal')
        : (res.reply ?? this.translate.instant('ai_assistant.empty_reply'));
      const acciones = res.acciones ?? [];
      this.mensajes.update(m => [...m, { role: 'assistant', content: reply, enlaces: res.enlaces ?? [], acciones }]);
      // Una propuesta nueva sustituye a la anterior del mismo día (lo hace el servidor):
      // las pendientes que traía la recarga ya no valen.
      if (acciones.some(a => a.estado === 'propuesta')) this.pendientes.set([]);
    } catch (e: unknown) {
      // La edge function distingue sin acceso, sin configurar, modelo caído…
      // Antes todo caía en el mismo texto genérico.
      this.mensajes.update(m => [...m, { role: 'error', content: this.edgeErr.mensaje(e, 'ai_assistant.error') }]);
    } finally {
      this.enviando.set(false);
    }
  }

  // ── Acciones del agente ───────────────────────────────────────────────────

  enlacesDe(m: Burbuja): EnlaceAsistente[] { return (m as BurbujaAsistente).enlaces ?? []; }
  accionesDe(m: Burbuja): AccionAsistente[] { return (m as BurbujaAsistente).acciones ?? []; }

  decision(a: AccionAsistente): DecisionAccion | null { return this.decisiones()[a.id] ?? null; }

  /** Confirmar o descartar. Se bloquea el botón al instante: un doble clic no envía dos veces. */
  async decidir(a: AccionAsistente, decision: 'confirmar' | 'descartar'): Promise<void> {
    const expId = this.seleccionado();
    if (!expId || this.decision(a)?.estado === 'enviando') return;
    this.decisiones.update(d => ({ ...d, [a.id]: { estado: 'enviando' } }));
    try {
      const r = await this.asistente.decidirAccion(expId, a.id, decision, this.translate.currentLang);
      const estado: DecisionAccion['estado'] =
        r.accion.estado === 'ejecutada' ? 'hecha' : r.accion.estado === 'descartada' ? 'descartada' : 'error';
      this.decisiones.update(d => ({ ...d, [a.id]: {
        estado, mensaje: this.translate.instant(r.mensaje_key, this.paramsLegibles(r.params)), enlaces: r.enlaces ?? [],
      } }));
    } catch (e: unknown) {
      this.decisiones.update(d => ({ ...d, [a.id]: { estado: 'error', mensaje: this.edgeErr.mensaje(e, 'ai_assistant.error') } }));
    }
  }

  /** Parámetros del mensaje del servidor con las fechas ISO ya formateadas. */
  private paramsLegibles(p: Record<string, unknown> | undefined): Record<string, unknown> {
    const out: Record<string, unknown> = { ...(p ?? {}) };
    for (const [k, v] of Object.entries(out)) {
      if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) out[k] = this.fechaLarga(v);
    }
    return out;
  }

  /** Fecha YYYY-MM-DD de una propuesta, en el idioma activo (no ISO). */
  fechaLarga(iso: string | null | undefined): string {
    if (!iso) return '';
    const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return String(iso);
    const locale = ({ es: 'es-CA', en: 'en-CA', fr: 'fr-CA' } as Record<string, string>)[this.translate.currentLang] ?? 'fr-CA';
    return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(y, m - 1, d));
  }

  /** Texto del chip de un enlace del agente. */
  etiquetaEnlace(e: EnlaceAsistente): string {
    return this.translate.instant(`ai_assistant.enlace_${e.tipo}`, { numero: e.numero ?? '' });
  }

  iconoEnlace(e: EnlaceAsistente): string {
    return ({ expediente: 'bi-folder2-open', contrato: 'bi-file-earmark-text', contrato_pdf: 'bi-file-earmark-pdf',
              obra: 'bi-hammer', oferta: 'bi-chat-square-quote' } as Record<string, string>)[e.tipo] ?? 'bi-arrow-right';
  }

  // ── Voz ───────────────────────────────────────────────────────────────────

  /** Dictado: el texto reconocido se añade al cuadro; se envía con el botón, como lo escrito. */
  alternarVoz(): void {
    if (!SR) return;
    if (this.escuchando()) { this.reconocedor?.stop(); return; }
    const rec = new SR();
    rec.lang = LOCALE_VOZ[this.translate.currentLang] ?? 'fr-CA';
    rec.interimResults = false;
    rec.continuous = false;
    const base = this.borrador().trim();
    rec.onresult = (ev: any) => {
      const texto = Array.from(ev.results as ArrayLike<any>).map((r: any) => r[0]?.transcript ?? '').join(' ').trim();
      if (texto) this.borrador.set(base ? `${base} ${texto}` : texto);
    };
    rec.onerror = () => this.escuchando.set(false);
    rec.onend   = () => { this.escuchando.set(false); this.reconocedor = null; };
    this.reconocedor = rec;
    this.escuchando.set(true);
    try { rec.start(); } catch { this.escuchando.set(false); this.reconocedor = null; }
  }

  ngOnDestroy(): void {
    this.reconocedor?.stop();
  }

  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.enviarBorrador();
    }
  }
}
