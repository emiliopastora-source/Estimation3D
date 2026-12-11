import {
  ChangeDetectionStrategy, Component, ElementRef, ViewEncapsulation, computed, inject, input, output,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { INSTAGRAM, LANG_NAMES, MEDIA, PHONE } from '../../landing-page/landing.data';
import { Lang, LangService } from '../../services/lang.service';
import { PAGE_CTA, SitePage, scrollToSection } from '../site-page';
import { mobileMenu } from './mobile-menu';

interface NavLink {
  readonly label: string;
  readonly path: string;
  readonly fragment?: string;
  /** Página a la que lleva el enlace: se marca con `aria-current`. */
  readonly page?: SitePage;
  /** En la landing, sección de la propia página a la que se desplaza. */
  readonly homeId?: string;
}

const NAV_LINKS: readonly NavLink[] = [
  { label: 'home.nav.how', path: '/', fragment: 'processus', homeId: 'processus' },
  { label: 'home.nav.services', path: '/', fragment: 'services', homeId: 'services' },
  { label: 'home.nav.contractors', path: '/entrepreneurs', page: 'pros', homeId: 'entrepreneurs' },
  { label: 'home.legal.title', path: '/mentions-legales', page: 'legal' },
];

/**
 * Cabecera de las páginas públicas (diseño «Estimation3D - Accueil»): logo,
 * enlaces, botón principal de la página, teléfono, Instagram, acceso e idioma. Por debajo
 * de 1360 px los enlaces pasan a un menú desplegable.
 *
 * Los tokens --lp-* llegan heredados de la página, que incluye
 * `styles/accueil-base.css`.
 */
@Component({
  selector: 'app-site-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.Emulated,
  imports: [RouterLink, TranslatePipe],
  templateUrl: './site-header.component.html',
  styleUrls: ['../styles/accueil-core.css', './site-header.component.css'],
})
export class SiteHeaderComponent {
  readonly page = input.required<SitePage>();
  /** Solo en la landing: el botón principal abre su formulario de visita. */
  readonly visit = output<void>();

  readonly lang = inject(LangService);
  readonly langs = this.lang.langs;
  readonly langNames = LANG_NAMES;
  readonly media = MEDIA;
  readonly phone = PHONE;
  readonly instagram = INSTAGRAM;
  readonly links = NAV_LINKS;
  readonly cta = computed(() => PAGE_CTA[this.page()]);
  readonly menu = mobileMenu();

  private host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;

  setLang(l: Lang): void { this.lang.set(l); }

  scrollTo(id: string, event: Event): void { scrollToSection(this.host, id, event); }

  onLangChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as Lang;
    if (this.langs.includes(value)) this.setLang(value);
  }

  /**
   * En la landing el logo vuelve arriba: al estar ya en `/` el router ignora
   * la navegación y el scroll no se movería.
   */
  onLogo(event: Event): void {
    if (this.page() !== 'home') return;
    event.preventDefault();
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  }
}
