import {
  ChangeDetectionStrategy, Component, ViewEncapsulation, computed, signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { TranslatePipe } from '@ngx-translate/core';

import { scrollOnArrival } from '../scroll-on-arrival';
import { SiteFooterComponent } from '../site-footer/site-footer.component';
import { SiteHeaderComponent } from '../site-header/site-header.component';
import { FEATURED_IMAGE, JOURNAL_CARDS, JOURNAL_CATS, JournalCat, PHONE } from './journal.data';

/**
 * Le Journal — página pública (sin guard), con el diseño de la landing
 * («Estimation3D - Accueil»): cabecera y pie son `app-site-header` y
 * `app-site-footer`; botones y llamada final vienen de `../styles/`.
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
  imports: [RouterLink, TranslatePipe, SiteHeaderComponent, SiteFooterComponent],
  templateUrl: './journal.component.html',
  styleUrls: ['../styles/accueil-core.css', '../styles/accueil-base.css', './journal.component.css'],
  host: { class: 'e3-journal e3-accueil' },
})
export class JournalComponent {
  readonly featuredImage = FEATURED_IMAGE;
  readonly phone = PHONE;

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
}
