import {ChangeDetectionStrategy, Component, DestroyRef, inject, OnInit, signal} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {RouterLink} from '@angular/router';
import {FormsModule} from '@angular/forms';
import {Subject} from 'rxjs';
import {debounceTime, distinctUntilChanged, switchMap} from 'rxjs/operators';
import {SearchService} from '../_services/search.service';
import {ImageService} from '../_services/image.service';
import {SearchResult} from '../_models/search/search-result';

/**
 * Search (phone tab; desktop uses the box in the top bar): type, see matching books, tap one.
 */
@Component({
  selector: 'app-read-search',
  imports: [RouterLink, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="search">
      <h1>Search</h1>
      <div class="find">
        <i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i>
        <input class="form-control" type="search" placeholder="Title or author" aria-label="Search books" autofocus
               [ngModel]="q()" (ngModelChange)="onQuery($event)" />
      </div>
      @if (q().trim().length < 2) {
        <p class="hint">Type at least two letters.</p>
      } @else if (busy()) {
        <p class="hint">Searching…</p>
      } @else if (results().length === 0) {
        <p class="hint">Nothing found for "{{ q() }}".</p>
      }
      <ul>
        @for (r of results(); track r.seriesId) {
          <li>
            <a class="dark-exempt" [routerLink]="['/library', r.libraryId, 'series', r.seriesId]">
              <img [src]="imageService.getSeriesCoverImage(r.seriesId)" alt="" loading="lazy" onerror="this.style.visibility='hidden'" />
              <span class="name">{{ r.name }}<span class="lib">{{ r.libraryName }}</span></span>
              <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
            </a>
          </li>
        }
      </ul>
    </section>
  `,
  styles: `
    :host { display: block; }
    .search { max-width: 40rem; margin: 0 auto; padding: 1.5rem 1rem 2rem; }
    h1 { font-family: var(--read-display); font-weight: 400; font-size: 2rem; letter-spacing: -0.02em; margin: 0 0 1rem; }
    .find { position: relative;
      i { position: absolute; left: 0.875rem; top: 50%; transform: translateY(-50%); color: var(--read-sub); }
      input { padding-left: 2.5rem; height: 3rem; font-size: 1rem; } }
    .hint { color: var(--read-sub); font-size: 0.875rem; margin: 1rem 0 0; }
    ul { list-style: none; padding: 0; margin: 1rem 0 0; }
    li a { display: flex; align-items: center; gap: 0.875rem; padding: 0.625rem 0; border-bottom: 1px solid var(--read-line); color: var(--read-fg); text-decoration: none; }
    img { width: 2.5rem; aspect-ratio: 2/3; object-fit: cover; border-radius: var(--r1); background: var(--read-chip); flex: none; }
    .name { flex: 1; min-width: 0; font-size: 0.9375rem; display: flex; flex-direction: column; }
    .lib { font-family: var(--read-mono); font-size: 0.625rem; text-transform: uppercase; color: var(--read-sub); margin-top: 2px; }
    li i { color: var(--read-sub); font-size: 0.75rem; }
  `,
})
export class ReadSearchComponent implements OnInit {
  private readonly searchService = inject(SearchService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly imageService = inject(ImageService);
  protected readonly q = signal('');
  protected readonly results = signal<SearchResult[]>([]);
  protected readonly busy = signal(false);
  private readonly q$ = new Subject<string>();

  ngOnInit() {
    this.q$.pipe(debounceTime(250), distinctUntilChanged(), switchMap(q => {
      this.busy.set(q.length >= 2);
      return this.searchService.search(q.length >= 2 ? q : '');
    }), takeUntilDestroyed(this.destroyRef)).subscribe({
      next: r => { this.results.set(r.series ?? []); this.busy.set(false); },
      error: () => this.busy.set(false),
    });
  }

  onQuery(v: string) {
    this.q.set(v);
    this.q$.next(v.trim());
  }
}
