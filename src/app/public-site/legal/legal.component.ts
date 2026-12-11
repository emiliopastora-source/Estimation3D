import {
  ChangeDetectionStrategy, Component, DestroyRef, ElementRef, ViewEncapsulation, inject,
} from '@angular/core';
import { ViewportScroller } from '@angular/common';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { Lang, LangService } from '../../services/lang.service';
import { mobileMenu } from '../mobile-menu';
import { scrollOnArrival } from '../scroll-on-arrival';
import { EMAIL, LANG_NAMES, LEGAL_BLOCKS, MEDIA, PHONE } from './legal.data';

/**
 * Mentions légales — página pública (sin guard) con el diseño de la landing
 * («Estimation3D - Accueil»): cabecera, pie y barra móvil vienen de
 * `../styles/accueil-base.css`. Antes era la última sección de la landing;
 * `/#mentions-legales` redirige aquí.
 */
@Component({
  selector: 'app-legal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.Emulated,
  imports: [RouterLink, TranslatePipe],
  templateUrl: './legal.component.html',
  styleUrls: ['../styles/accueil-base.css', './legal.component.css'],
  host: { class: 'e3-legal e3-accueil' },
})
export class LegalComponent {
  private viewportScroller = inject(ViewportScroller);
  private destroyRef = inject(DestroyRef);
  private host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;

  readonly lang = inject(LangService);
  readonly langs = this.lang.langs;
  readonly langNames = LANG_NAMES;
  /** Menú de la cabecera por debajo de 1360 px. */
  readonly menu = mobileMenu();

  readonly media = MEDIA;
  readonly phone = PHONE;
  readonly email = EMAIL;
  readonly blocks = LEGAL_BLOCKS;

  constructor() {
    // El ancla que resuelve el router (`/mentions-legales#ml-privacy`) no
    // respeta `scroll-margin-top`: sin este desfase la cabecera fija taparía
    // el título del bloque. Se restablece al salir de la página.
    this.viewportScroller.setOffset(() => [0, this.headerHeight()]);
    this.destroyRef.onDestroy(() => this.viewportScroller.setOffset([0, 0]));
    scrollOnArrival();
  }

  setLang(l: Lang): void { this.lang.set(l); }

  onLangChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as Lang;
    if (this.langs.includes(value)) this.setLang(value);
  }

  /** Índice de la página: desplazamiento suave a un bloque, dentro del host. */
  goTo(id: string, event?: Event): void {
    event?.preventDefault();
    const el = this.host.querySelector<HTMLElement>('#' + id);
    if (!el) return;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }

  private headerHeight(): number {
    return this.host.querySelector('.hdr')?.getBoundingClientRect().height ?? 0;
  }
}
