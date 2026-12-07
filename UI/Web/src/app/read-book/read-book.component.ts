import {ChangeDetectionStrategy, Component, computed, DestroyRef, HostListener, inject, OnInit, signal} from '@angular/core';
import {takeUntilDestroyed} from '@angular/core/rxjs-interop';
import {ActivatedRoute, Router, RouterLink} from '@angular/router';
import {FormsModule} from '@angular/forms';
import {catchError, forkJoin, of} from 'rxjs';
import {ToastrService} from '@openng/ngx-toastr';
import {Series} from '../_models/series';
import {SeriesMetadata} from '../_models/metadata/series-metadata';
import {Shelf} from '../_models/shelf';
import {MangaFormat} from '../_models/manga-format';
import {SeriesService} from '../_services/series.service';
import {ShelfService} from '../_services/shelf.service';
import {ImageService} from '../_services/image.service';
import {AccountService} from '../_services/account.service';
import {NowReading, READ_WORDS_PER_PAGE, ReadNowService} from '../_services/read-now.service';
import {ReaderService} from '../_services/reader.service';
import {BookService} from '../book-reader/_services/book.service';
import {BookChapterItem} from '../book-reader/_models/book-chapter-item';
import {DownloadButtonComponent} from '../series-detail/_components/download-button/download-button.component';
import {DownloadEntityType} from '../shared/_models/download-queue-item';

interface TocRow { title: string; page: number; state: 'done' | 'here' | 'next'; }

/**
 * Book page: read it, see where you are, put it on a shelf. Everything else (edit details, volumes, files)
 * is on the full page behind "Manage" for admins.
 */
@Component({
  selector: 'app-read-book',
  imports: [RouterLink, FormsModule, DownloadButtonComponent],
  templateUrl: './read-book.component.html',
  styleUrl: './read-book.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ReadBookComponent implements OnInit {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly seriesService = inject(SeriesService);
  private readonly shelfService = inject(ShelfService);
  private readonly readerService = inject(ReaderService);
  private readonly bookService = inject(BookService);
  private readonly readNow = inject(ReadNowService);
  private readonly toastr = inject(ToastrService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly accountService = inject(AccountService);
  protected readonly imageService = inject(ImageService);
  protected readonly DownloadEntityType = DownloadEntityType;

  readonly series = signal<Series | null>(null);
  readonly meta = signal<SeriesMetadata | null>(null);
  readonly place = signal<NowReading | null>(null);
  readonly toc = signal<TocRow[]>([]);
  readonly shelves = signal<Shelf[]>([]);
  readonly onShelves = signal<Set<number>>(new Set());
  readonly menuOpen = signal(false);
  readonly newShelf = signal('');
  readonly showAllText = signal(false);
  readonly showAllToc = signal(false);

  readonly started = computed(() => (this.series()?.pagesRead ?? 0) > 0);
  readonly finished = computed(() => { const s = this.series(); return !!s && s.pages > 0 && s.pagesRead >= s.pages; });
  readonly authors = computed(() => (this.meta()?.writers ?? []).map(w => w.name));
  readonly summary = computed(() => {
    const raw = this.meta()?.summary || '';
    return raw.replace(/\*\*/g, '');  // imports often wrap whole paragraphs in ** marks
  });
  /** read.: only long descriptions get clamped with a More link (a two-word description had a useless More) */
  readonly summaryIsLong = computed(() => {
    // count the visible text; DOMParser builds an inert document (no scripts run), only its text is read
    const text = new DOMParser().parseFromString(this.summary(), 'text/html').body.textContent ?? '';
    return text.trim().length > 260;
  });
  readonly shelfLabel = computed(() => {
    const n = this.onShelves().size;
    return n === 0 ? 'Add to shelf' : n === 1 ? 'On 1 shelf' : `On ${n} shelves`;
  });
  readonly visibleToc = computed(() => {
    const rows = this.toc();
    if (this.showAllToc() || rows.length <= 8) return rows;
    const here = Math.max(0, rows.findIndex(r => r.state === 'here'));
    const start = Math.max(0, Math.min(here - 2, rows.length - 8));
    return rows.slice(start, start + 8);
  });

  ngOnInit() {
    this.route.paramMap.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(p => this.load(Number(p.get('seriesId'))));
  }

  @HostListener('document:keydown.escape')
  closeMenu() { this.menuOpen.set(false); }

  private load(seriesId: number) {
    this.series.set(null); this.meta.set(null); this.place.set(null); this.toc.set([]); this.menuOpen.set(false);
    this.seriesService.getSeries(seriesId).subscribe(s => {
      this.series.set(s);
      this.readNow.forSeries(s).subscribe(p => { this.place.set(p); this.loadToc(s, p); });
    });
    this.seriesService.getMetadata(seriesId).subscribe(m => this.meta.set(m));
    forkJoin({
      all: this.shelfService.getShelves().pipe(catchError(() => of([] as Shelf[]))),
      mine: this.shelfService.getShelvesForSeries(seriesId).pipe(catchError(() => of([] as Shelf[]))),
    }).subscribe(({all, mine}) => {
      this.shelves.set([...all].sort((a, b) => a.title.localeCompare(b.title)));
      this.onShelves.set(new Set(mine.map(s => s.id)));
    });
  }

  private loadToc(s: Series, p: NowReading | null) {
    if (s.format !== MangaFormat.EPUB || !p) return;
    forkJoin({
      info: this.bookService.getBookInfo(p.chapter.id, true).pipe(catchError(() => of(null))),
      items: this.bookService.getBookChapters(p.chapter.id).pipe(catchError(() => of([] as BookChapterItem[]))),
    }).subscribe(({info, items}) => {
      const counts = info?.sectionWordCounts;
      if (!counts?.length || !items?.length) return;
      const starts: number[] = [];
      let pos = 0;
      for (const w of counts) { starts.push(pos); pos += w >= 20 ? w : READ_WORDS_PER_PAGE; }
      const rows = items  // top level only: the chapters people think in
        .filter(i => starts[i.page] !== undefined && i.title?.trim())
        .map(i => ({title: i.title.trim(), page: Math.floor(starts[i.page] / READ_WORDS_PER_PAGE) + 1}));
      const current = this.started() ? p.page : 0;
      let hereIdx = -1;
      rows.forEach((r, i) => { if (r.page <= current) hereIdx = i; });
      this.toc.set(rows.map((r, i) => ({...r, state: i < hereIdx ? 'done' : i === hereIdx ? 'here' : 'next'})));
    });
  }

  read() {
    const p = this.place();
    const s = this.series();
    if (!s) return;
    if (p) {
      this.router.navigate(this.readerService.getNavigationArray(s.libraryId, s.id, p.chapter.id, s.format));
    } else {
      this.readerService.getCurrentChapter(s.id).subscribe(ch =>
        this.router.navigate(this.readerService.getNavigationArray(s.libraryId, s.id, ch.id, s.format)));
    }
  }

  hours(h: number) {
    return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.round(h)} h`;
  }

  toggleShelf(shelf: Shelf) {
    const s = this.series();
    if (!s) return;
    const on = this.onShelves().has(shelf.id);
    const next = new Set(this.onShelves());
    on ? next.delete(shelf.id) : next.add(shelf.id);
    this.onShelves.set(next);
    const call = on ? this.shelfService.removeSeriesFromShelf(shelf.id, [s.id]) : this.shelfService.addSeriesToShelf(shelf.id, [s.id]);
    call.subscribe({
      error: () => {
        const back = new Set(this.onShelves());
        on ? back.add(shelf.id) : back.delete(shelf.id);
        this.onShelves.set(back);
        this.toastr.error('Could not change the shelf.');
      },
    });
  }

  createShelf() {
    const title = this.newShelf().trim();
    const s = this.series();
    if (!title || !s) return;
    this.shelfService.createShelf(title).subscribe(all => {
      const created = all.find(x => x.title === title);
      this.shelves.set([...all].sort((a, b) => a.title.localeCompare(b.title)));
      this.newShelf.set('');
      if (created) this.toggleShelf(created);
    });
  }
}
