import {ChangeDetectionStrategy, Component} from '@angular/core';
import {RouterLink, RouterLinkActive} from '@angular/router';

/**
 * Phone navigation: the same three places as the desktop top bar, plus Search.
 */
@Component({
  selector: 'app-read-tabbar',
  imports: [RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="tabbar" aria-label="Main">
      <a class="dark-exempt" routerLink="/home" routerLinkActive="is-on"><i class="fa-solid fa-house" aria-hidden="true"></i><span>Home</span></a>
      <a class="dark-exempt" routerLink="/library/1" routerLinkActive="is-on"><i class="fa-solid fa-book" aria-hidden="true"></i><span>Library</span></a>
      <a class="dark-exempt" routerLink="/shelves" routerLinkActive="is-on"><i class="fa-solid fa-bars-staggered" aria-hidden="true"></i><span>Shelves</span></a>
      <a class="dark-exempt" routerLink="/search" routerLinkActive="is-on"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><span>Search</span></a>
    </nav>
  `,
  styles: `
    :host { display: block; }
    .tabbar {
      position: fixed; z-index: 1040; left: 0; right: 0; bottom: 0;
      padding: 0.5rem 0 calc(0.5rem + env(safe-area-inset-bottom, 0px));
      background: var(--read-card); border-top: 1px solid var(--read-line);
      display: grid; grid-template-columns: repeat(4, 1fr);
    }
    a {
      display: flex; flex-direction: column; align-items: center; gap: 0.25rem;
      color: var(--read-sub); text-decoration: none; font-size: 0.6875rem; padding: 0.25rem 0;
      i { font-size: 1.125rem; }
    }
    a.is-on { color: var(--read-fg); font-weight: 600; }
  `,
})
export class ReadTabbarComponent {}
