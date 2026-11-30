import {ChangeDetectionStrategy, Component, computed, DestroyRef, ElementRef, inject, OnDestroy, OnInit, signal, viewChild} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {FormsModule} from '@angular/forms';
import {Subject} from 'rxjs';
import {debounceTime, distinctUntilChanged} from 'rxjs/operators';
import {Series} from '../_models/series';
import {Library} from '../_models/library/library';
import {ImageService} from '../_services/image.service';
import {LibraryService} from '../_services/library.service';
import {ReadFilter, ReadLibraryQuery, ReadSort} from '../_services/read-library.query';

/**
 * Library: find a book. Search, four filters, a sort, and covers with titles. Nothing else.
 * State lives in the URL (?show=&sort=&q=) so Back returns to the same view.
 */
@Component({
  selector: 'app-read-library',
  imports: [RouterLink, FormsModule],
  templateUrl: './read-library.component.html',
  styleUrl: './read-library.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReadLibraryComponent implements OnInit, OnDestroy {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly query = inject(ReadLibraryQuery);
  private readonly libraryService = inject(LibraryService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly imageService = inject(ImageService);

  private readonly sentinel = viewChild<ElementRef<HTMLElement>>('sentinel');
  private observer?: IntersectionObserver;
  private readonly search$ = new Subject<string>();

  readonly libraryId = signal(1);
  readonly libraries = signal<Library[]>([]);
  readonly libraryName = computed(() => this.libraries().find(l => l.id === this.libraryId())?.name ?? 'Library');

  readonly filter = signal<ReadFilter>('all');
  readonly sort = signal<ReadSort>('added');
  readonly search = signal('');
  readonly items = signal<Series[]>([]);
  readonly total = signal(0);
  readonly allCount = signal<number | null>(null);
  readonly readingCount = signal<number | null>(null);
  readonly loading = signal(true);
  private pageNumber = 1;
  private loadToken = 0;
  readonly hasMore = computed(() => this.items().length < this.total());

  readonly filters: {id: ReadFilter; label: string}[] = [
    {id: 'all', label: 'All'}, {id: 'reading', label: 'Reading'}, {id: 'unread', label: 'Not started'}, {id: 'finished', label: 'Finished'},
  ];
  readonly sorts: {id: ReadSort; label: string}[] = [
    {id: 'added', label: 'Recently added'}, {id: 'recent-read', label: 'Recently read'}, {id: 'title', label: 'Title A–Z'},
  ];

  ngOnInit() {
    this.libraryService.getLibraries().subscribe(libs => this.libraries.set(libs));

    this.search$.pipe(debounceTime(300), distinctUntilChanged(), takeUntilDestroyed(this.destroyRef))
      .subscribe(q => this.setParams({q: q || null}));

    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(p => {
      this.libraryId.set(Number(p.get('libraryId')) || 1);
      this.loadCounts();
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(qp => {
      this.filter.set((qp.get('show') as ReadFilter) || 'all');
      this.sort.set((qp.get('sort') as ReadSort) || 'added');
      this.search.set(qp.get('q') || '');
      this.reload();
    });

    queueMicrotask(() => this.watchEnd());
  }

  ngOnDestroy() {
    this.observer?.disconnect();
  }

  setFilter(f: ReadFilter) { this.setParams({show: f === 'all' ? null : f}); }
  setSort(s: ReadSort) { this.setParams({sort: s === 'added' ? null : s}); }
  onSearch(q: string) { this.search.set(q); this.search$.next(q.trim()); }
  clearSearch() { this.onSearch(''); }
  switchLibrary(id: number) { this.router.navigate(['/library', id], {queryParamsHandling: 'preserve'}); }

  percent(s: Series) {
    return s.pages > 0 ? Math.round(100 * s.pagesRead / s.pages) : 0;
  }

  loadMore() {
    if (this.loading() || !this.hasMore()) return;
    this.pageNumber++;
    this.fetch(false);
  }

  private setParams(params: Record<string, string | null>) {
    this.router.navigate([], {relativeTo: this.route, queryParams: params, queryParamsHandling: 'merge', replaceUrl: true});
  }

  private reload() {
    this.pageNumber = 1;
    this.fetch(true);
  }

  private fetch(replace: boolean) {
    const token = ++this.loadToken;
    this.loading.set(true);
    this.query.page({libraryId: this.libraryId(), filter: this.filter(), sort: this.sort(), search: this.search(), pageNumber: this.pageNumber, pageSize: 48})
      .subscribe({
        next: r => {
          if (token !== this.loadToken) return;
          this.total.set(r.total);
          this.items.set(replace ? r.items : [...this.items(), ...r.items]);
          this.loading.set(false);
          // If the end of the list is still on screen, ask again (the observer only fires on changes)
          const el = this.sentinel()?.nativeElement;
          if (el && this.observer) setTimeout(() => { this.observer!.unobserve(el); this.observer!.observe(el); });
        },
        error: () => { if (token === this.loadToken) this.loading.set(false); },
      });
  }

  private loadCounts() {
    const libraryId = this.libraryId();
    this.query.count({libraryId}).subscribe(n => this.allCount.set(n));
    this.query.count({libraryId, filter: 'reading'}).subscribe(n => this.readingCount.set(n));
  }

  private watchEnd() {
    const el = this.sentinel()?.nativeElement;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(([e]) => { if (e.isIntersecting) this.loadMore(); }, {rootMargin: '600px'});
    this.observer.observe(el);
  }
}
