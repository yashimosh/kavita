import {ChangeDetectionStrategy, Component, computed, DestroyRef, inject, OnInit, signal} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {FormsModule} from '@angular/forms';
import {Subject} from 'rxjs';
import {debounceTime, distinctUntilChanged, switchMap} from 'rxjs/operators';
import {ToastrService} from '@openng/ngx-toastr';
import {Shelf} from '../../../_models/shelf';
import {Series} from '../../../_models/series';
import {SearchResult} from '../../../_models/search/search-result';
import {ShelfService} from '../../../_services/shelf.service';
import {ImageService} from '../../../_services/image.service';
import {SearchService} from '../../../_services/search.service';

type SortMode = 'added' | 'title' | 'progress';

/**
 * One shelf: switch to other shelves, find and sort its books, add books by searching the library,
 * remove books with a visible button (edit mode) and undo.
 */
@Component({
  selector: 'app-shelf-detail',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './shelf-detail.component.html',
  styleUrls: ['./shelf-detail.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class ShelfDetailComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly shelfService = inject(ShelfService);
  private readonly searchService = inject(SearchService);
  private readonly toastr = inject(ToastrService);
  private readonly destroyRef = inject(DestroyRef);
  public readonly imageService = inject(ImageService);

  readonly shelves = signal<Shelf[]>([]);
  readonly shelfId = signal(0);
  readonly shelf = computed(() => this.shelves().find(s => s.id === this.shelfId()) ?? null);
  readonly series = signal<Series[]>([]);
  readonly isLoading = signal(true);

  readonly filter = signal('');
  readonly sort = signal<SortMode>('added');
  readonly editing = signal(false);
  readonly renaming = signal(false);
  readonly menuOpen = signal(false);
  editTitle = '';

  readonly visible = computed(() => {
    const q = this.filter().trim().toLowerCase();
    let list = q ? this.series().filter(s => s.name.toLowerCase().includes(q)) : [...this.series()];
    if (this.sort() === 'title') list.sort((a, b) => (a.sortName || a.name).localeCompare(b.sortName || b.name));
    if (this.sort() === 'progress') list.sort((a, b) => this.progress(b) - this.progress(a));
    return list;
  });

  // Add-books panel
  readonly adding = signal(false);
  readonly query = signal('');
  readonly results = signal<SearchResult[]>([]);
  readonly searching = signal(false);
  readonly inShelf = computed(() => new Set(this.series().map(s => s.id)));
  private readonly query$ = new Subject<string>();

  ngOnInit() {
    this.query$.pipe(
      debounceTime(250),
      distinctUntilChanged(),
      switchMap(q => {
        this.searching.set(q.trim().length > 1);
        return this.searchService.search(q.trim().length > 1 ? q.trim() : '');
      }),
      takeUntilDestroyed(this.destroyRef),
    ).subscribe({
      next: res => { this.results.set(res.series ?? []); this.searching.set(false); },
      error: () => this.searching.set(false),
    });

    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(params => {
      const id = Number(params.get('shelfId'));
      this.shelfId.set(id);
      this.editing.set(false);
      this.renaming.set(false);
      this.menuOpen.set(false);
      this.filter.set('');
      this.loadShelf(id);
    });

    if (this.route.snapshot.queryParamMap.get('add')) this.openAdd();
  }

  loadShelf(shelfId: number) {
    this.isLoading.set(true);
    this.shelfService.getShelves().subscribe(shelves => {
      this.shelves.set([...shelves].sort((a, b) => a.title.localeCompare(b.title)));
      this.editTitle = this.shelf()?.title ?? '';
    });
    this.shelfService.getSeriesInShelf(shelfId).subscribe({
      next: s => { this.series.set(s); this.isLoading.set(false); },
      error: () => this.isLoading.set(false),
    });
  }

  progress(s: Series) {
    return s.pages > 0 ? Math.round(100 * s.pagesRead / s.pages) : 0;
  }

  openSeries(s: Series) {
    if (this.editing()) return;
    this.router.navigate(['/library', s.libraryId, 'series', s.id]);
  }

  remove(s: Series) {
    const shelfId = this.shelfId();
    const before = this.series();
    this.series.update(arr => arr.filter(x => x.id !== s.id));
    this.bumpCount(-1);
    this.shelfService.removeSeriesFromShelf(shelfId, [s.id]).subscribe({
      next: () => {
        this.toastr.info(`Removed "${s.name}". Tap to undo.`, '', {timeOut: 6000}).onTap.subscribe(() => {
          this.shelfService.addSeriesToShelf(shelfId, [s.id]).subscribe(() => {
            this.series.set(before);
            this.bumpCount(1);
          });
        });
      },
      error: () => { this.series.set(before); this.bumpCount(1); this.toastr.error('Could not remove the book.'); },
    });
  }

  // ---- add books ----
  openAdd() {
    this.adding.set(true);
    this.editing.set(false);
    this.query.set('');
    this.results.set([]);
  }

  closeAdd() {
    this.adding.set(false);
  }

  onQuery(q: string) {
    this.query.set(q);
    this.query$.next(q);
  }

  toggleResult(r: SearchResult) {
    const shelfId = this.shelfId();
    if (this.inShelf().has(r.seriesId)) {
      const existing = this.series().find(s => s.id === r.seriesId);
      if (existing) this.remove(existing);
      return;
    }
    this.shelfService.addSeriesToShelf(shelfId, [r.seriesId]).subscribe({
      next: () => {
        this.bumpCount(1);
        this.shelfService.getSeriesInShelf(shelfId).subscribe(s => this.series.set(s));
      },
      error: () => this.toastr.error('Could not add the book.'),
    });
  }

  // ---- shelf actions ----
  startRename() {
    this.editTitle = this.shelf()?.title ?? '';
    this.renaming.set(true);
    this.menuOpen.set(false);
  }

  saveTitle() {
    const s = this.shelf();
    const title = this.editTitle.trim();
    if (!s || !title) { this.renaming.set(false); return; }
    this.shelfService.updateShelf(s.id, title, s.summary ?? undefined).subscribe(() => {
      this.shelves.update(list => list.map(x => x.id === s.id ? {...x, title} : x));
      this.renaming.set(false);
    });
  }

  deleteShelf() {
    const s = this.shelf();
    this.menuOpen.set(false);
    if (!s) return;
    if (!confirm(`Delete the shelf "${s.title}"? The books stay in your library.`)) return;
    this.shelfService.deleteShelf(s.id).subscribe(() => this.router.navigate(['/shelves']));
  }

  private bumpCount(by: number) {
    const id = this.shelfId();
    this.shelves.update(list => list.map(x => x.id === id ? {...x, itemCount: Math.max(0, x.itemCount + by)} : x));
  }
}
