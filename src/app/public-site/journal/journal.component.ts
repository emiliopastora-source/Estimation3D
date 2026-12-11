import {
  ChangeDetectionStrategy, Component, ViewEncapsulation, computed, inject, signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { Lang, LangService } from '../../services/lang.service';
import { mobileMenu } from '../mobile-menu';
import { scrollOnArrival } from '../scroll-on-arrival';
import {
  EMAIL, FEATURED_IMAGE, JOURNAL_CARDS, JOURNAL_CATS, JournalCat, LANG_NAMES, MEDIA, PHONE,
} from './journal.data';

/**
 * Le Journal — página pública (sin guard), con el diseño de la landing
 * («Estimation3D - Accueil»): cabecera, pie, botones y llamada final vienen de
 * `../styles/accueil-base.css`.
 *
 * El filtro por categoría del original ocultaba fichas con `style.display`;
 * aquí es una signal derivada, así que la rejilla sólo contiene las fichas
 * visibles y el lector de pantalla no anuncia las ocultas.
 *
 * La página no tiene anclas propias: los enlaces a `/#processus`, `/#services`
 * y `/#dossier` los resuelve la landing, que fija su propio desfase de
 * cabecera al montarse.
 */
@Component({
  selector: 'app-journal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.Emulated,
  imports: [RouterLink, TranslatePipe],
  templateUrl: './journal.component.html',
  styleUrls: ['../styles/accueil-base.css', './journal.component.css'],
  host: { class: 'e3-journal e3-accueil' },
})
export class JournalComponent {
  readonly lang = inject(LangService);
  readonly langs = this.lang.langs;
  readonly langNames = LANG_NAMES;
  /** Menú de la cabecera por debajo de 1360 px. */
  readonly menu = mobileMenu();

  readonly media = MEDIA;
  readonly featuredImage = FEATURED_IMAGE;
  readonly phone = PHONE;
  readonly email = EMAIL;

  readonly cats = JOURNAL_CATS;
  readonly activeCat = signal<JournalCat>('all');

  readonly cards = computed(() => {
    const cat = this.activeCat();
    return cat === 'all' ? JOURNAL_CARDS : JOURNAL_CARDS.filter(c => c.cat === cat);
  });

  constructor() {
    scrollOnArrival();
  }

  setCat(cat: JournalCat): void { this.activeCat.set(cat); }

  setLang(l: Lang): void { this.lang.set(l); }

  onLangChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as Lang;
    if (this.langs.includes(value)) this.setLang(value);
  }
}
