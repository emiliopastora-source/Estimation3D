import { Injectable, inject } from '@angular/core';
import { environment } from '../../environments/environment';
import { AuthSupabaseService } from './auth-supabase.service';
import { edgeError } from './edge-error.service';

export type ChatRol = 'user' | 'assistant';

export interface ChatMensaje {
  role:    ChatRol;
  content: string;
}

/** Enlace que devuelve el agente: ruta interna (con query) o URL firmada del PDF. */
export interface EnlaceAsistente {
  tipo:    'expediente' | 'contrato' | 'contrato_pdf' | 'obra' | 'oferta';
  numero?: string;
  ruta?:   string;
  query?:  Record<string, string>;
  url?:    string;
}

/**
 * Acción del agente. Las que fijan datos llegan como `propuesta` y no se
 * ejecutan hasta que el usuario pulsa Confirmar (segunda llamada, sin modelo).
 */
export interface AccionAsistente {
  id:                    string;
  herramienta:           'preparar_reporte_diario' | 'asignar_verificacion_firma' | string;
  estado:                'propuesta' | 'ejecutada' | 'rechazada' | 'descartada' | 'error';
  requiere_confirmacion: boolean;
  datos:                 Record<string, any>;
}

export interface RespuestaAsistente {
  reply:     string | null;
  refusal?:  boolean;
  acciones?: AccionAsistente[];
  enlaces?:  EnlaceAsistente[];
}

export interface ResultadoConfirmacion {
  accion:      AccionAsistente;
  mensaje_key: string;
  params?:     Record<string, unknown>;
  enlaces:     EnlaceAsistente[];
}

/** Las propuestas caducan a los 30 minutos en el servidor. */
const VIGENCIA_PROPUESTA_MS = 30 * 60 * 1000;

/**
 * Cliente del Asistente IA. Envía el historial de chat + el expediente
 * seleccionado a la función de borde `asistente-ia`, que reúne los datos reales
 * del expediente y consulta a Claude. La clave de la API nunca toca el frontend.
 */
@Injectable({ providedIn: 'root' })
export class AsistenteIaService {
  private auth = inject(AuthSupabaseService);

  async preguntar(
    expedienteId: string,
    messages:     ChatMensaje[],
    lang:         string,
  ): Promise<RespuestaAsistente> {
    const res = await fetch(`${environment.supabase.url}/functions/v1/asistente-ia`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${await this.auth.getAccessToken()}`,
      },
      body: JSON.stringify({ expedienteId, messages, lang }),
    });

    // Se propaga el código, no el texto: el mensaje de la función está solo en
    // español y lo traduce el componente con `EdgeErrorService`.
    if (!res.ok) throw await edgeError(res);
    return res.json() as Promise<RespuestaAsistente>;
  }

  /**
   * Confirma o descarta una acción propuesta. Idempotente en el servidor: un
   * doble clic devuelve el mismo resultado sin guardar dos veces.
   */
  async decidirAccion(
    expedienteId: string,
    accionId:     string,
    decision:     'confirmar' | 'descartar',
    lang:         string,
  ): Promise<ResultadoConfirmacion> {
    const res = await fetch(`${environment.supabase.url}/functions/v1/asistente-ia`, {
      method:  'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${await this.auth.getAccessToken()}`,
      },
      body: JSON.stringify({ expedienteId, lang, accion: { id: accionId, decision } }),
    });
    if (!res.ok) throw await edgeError(res);
    return res.json() as Promise<ResultadoConfirmacion>;
  }

  /** Propuestas aún vigentes del usuario en el expediente: sobreviven a recargar la página. */
  async propuestasPendientes(expedienteId: string, usuarioId: string): Promise<AccionAsistente[]> {
    const desde = new Date(Date.now() - VIGENCIA_PROPUESTA_MS).toISOString();
    // `asistente_accion` aún no está en los tipos generados de la base.
    const db = this.auth.client as unknown as { from: (t: string) => any };
    const { data, error } = await db.from('asistente_accion')
      .select('id, herramienta, estado, requiere_confirmacion, parametros, creado_en')
      .eq('expediente_id', expedienteId)
      .eq('usuario_id', usuarioId)          // la administración puede leer las de otros: solo las propias
      .eq('estado', 'propuesta')
      .gte('creado_en', desde)
      .order('creado_en', { ascending: true });
    if (error) throw new Error(error.message);
    return ((data ?? []) as any[]).map(a => ({
      id: a.id, herramienta: a.herramienta, estado: a.estado,
      requiere_confirmacion: a.requiere_confirmacion, datos: a.parametros ?? {},
    }));
  }

  /** Carga el historial persistido de la conversación de un expediente (RLS: solo el propio). */
  async cargarHistorial(expedienteId: string): Promise<ChatMensaje[]> {
    const { data, error } = await this.auth.client
      .from('asistente_conversacion')
      .select('role, content')
      .eq('expediente_id', expedienteId)
      .order('creado_en', { ascending: true });
    if (error) throw new Error(error.message);
    return (data ?? []) as ChatMensaje[];
  }

  /** Borra el historial persistido de la conversación de un expediente. */
  async limpiarHistorial(expedienteId: string): Promise<void> {
    const { error } = await this.auth.client
      .from('asistente_conversacion')
      .delete()
      .eq('expediente_id', expedienteId);
    if (error) throw new Error(error.message);
  }
}
