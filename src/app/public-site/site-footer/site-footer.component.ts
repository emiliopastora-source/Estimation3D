import {
  ChangeDetectionStrategy, Component, ElementRef, ViewEncapsulation, computed, inject, input, output,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { EMAIL, INSTAGRAM, LANG_NAMES, MEDIA, PHONE } from '../../landing-page/landing.data';
import { Lang, LangService } from '../../services/lang.service';
import { PAGE_CTA, SitePage, scrollToSection } from '../site-page';

interface FooterLink {
  readonly label: string;
  readonly path: string;
  /** Página a la que lleva: el enlace no se muestra estando en ella. */
  readonly page?: SitePage;
}

const FOOTER_LINKS: readonly FooterLink[] = [
  { label: 'home.footer.home', path: '/', page: 'home' },
  { label: 'landing.nav.journal', path: '/journal', page: 'journal' },
  { label: 'landing.nav.contractors', path: '/entrepreneurs', page: 'pros' },
  { label: 'landing.nav.login', path: '/login' },
  { label: 'home.legal.title', path: '/mentions-legales', page: 'legal' },
];

/**
 * Pie de las páginas públicas (diseño «Estimation3D - Accueil») con teléfono,
 * correo, Instagram, enlaces e idiomas, y la barra fija del móvil con «Appeler» y el botón
 * principal de la página.
 *
 * Los tokens --lp-* llegan heredados de la página, que incluye
 * `styles/accueil-base.css`.
 */
@Component({
  selector: 'app-site-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.Emulated,
  imports: [RouterLink, TranslatePipe],
  templateUrl: './site-footer.component.html',
  styleUrls: ['../styles/accueil-core.css', './site-footer.component.css'],
})
export class SiteFooterComponent {
  readonly page = input.required<SitePage>();
  /** Solo en la landing: el botón de la barra móvil abre su formulario de visita. */
  readonly visit = output<void>();

  readonly lang = inject(LangService);
  readonly langs = this.lang.langs;
  readonly langNames = LANG_NAMES;
  readonly media = MEDIA;
  readonly phone = PHONE;
  readonly email = EMAIL;
  readonly instagram = INSTAGRAM;
  readonly links = computed(() => FOOTER_LINKS.filter(l => l.page !== this.page()));
  readonly cta = computed(() => PAGE_CTA[this.page()]);

  private host = inject(ElementRef<HTMLElement>).nativeElement as HTMLElement;

  setLang(l: Lang): void { this.lang.set(l); }

  scrollTo(id: string, event: Event): void { scrollToSection(this.host, id, event); }
}
