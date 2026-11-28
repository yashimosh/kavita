import {ChangeDetectionStrategy, Component, inject, OnInit} from '@angular/core';
import {RouterLink, RouterLinkActive} from '@angular/router';
import {ReadNowService} from '../../../_services/read-now.service';

/**
 * Phone navigation: floating bar at the bottom with the main places, plus one yellow button that opens the book you are reading.
 */
@Component({
  selector: 'app-read-tabbar',
  imports: [RouterLink, RouterLinkActive],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <nav class="tabbar" aria-label="Main">
      <div class="bar">
        <a class="dark-exempt" routerLink="/home" routerLinkActive="is-on" aria-label="Today"><i class="fa-solid fa-house" aria-hidden="true"></i></a>
        <a class="dark-exempt" routerLink="/library/1" routerLinkActive="is-on" aria-label="Library"><i class="fa-solid fa-book" aria-hidden="true"></i></a>
        <a class="dark-exempt" routerLink="/shelves" routerLinkActive="is-on" aria-label="Shelves"><i class="fa-solid fa-bars-staggered" aria-hidden="true"></i></a>
        <a class="dark-exempt" routerLink="/all-series" routerLinkActive="is-on" aria-label="All books"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i></a>
      </div>
      <button type="button" class="fab read-grain" (click)="readNow.resume()"
              [attr.aria-label]="readNow.current() ? 'Continue ' + readNow.current()!.series.name : 'Open the library'">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 5.5C5.5 4.3 9 4.3 12 6.2c3-1.9 6.5-1.9 9-.7V19c-2.5-1.2-6-1.2-9 .7-3-1.9-6.5-1.9-9-.7z"/><path d="M12 6.2v13.5"/>
        </svg>
      </button>
    </nav>
  `,
  styles: `
    :host { display: block; }
    .tabbar {
      position: fixed; z-index: 1040; left: 0.875rem; right: 0.875rem;
      bottom: calc(0.875rem + env(safe-area-inset-bottom, 0px));
      display: flex; gap: 0.5rem; align-items: center;
    }
    .bar {
      flex: 1; height: 3.875rem; border-radius: var(--r3); background: var(--read-card);
      border: 1px solid var(--read-line);
      display: flex; justify-content: space-around; align-items: center; padding: 0 0.375rem;
    }
    .bar a {
      width: 2.875rem; height: 2.875rem; border-radius: var(--r2);
      display: grid; place-items: center; color: var(--read-sub); font-size: 1.05rem; text-decoration: none;
    }
    .bar a.is-on { background: var(--read-fg); color: var(--read-ink); }
    .fab {
      width: 3.875rem; height: 3.875rem; border-radius: var(--r3); border: 0; flex: none;
      background: var(--read-yellow); color: var(--read-ink); font-size: 1.25rem;
      display: grid; place-items: center; cursor: pointer;
    }
    .fab svg { position: relative; z-index: 1; }
  `,
})
export class ReadTabbarComponent implements OnInit {
  protected readonly readNow = inject(ReadNowService);

  ngOnInit() {
    if (!this.readNow.loaded()) this.readNow.refresh();
  }
}
