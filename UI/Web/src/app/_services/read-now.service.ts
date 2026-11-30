import {ReadLibraryQuery} from './read-library.query';
import {computed, inject, Injectable, signal} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {Router} from '@angular/router';
import {catchError, forkJoin, map, of, switchMap} from 'rxjs';
import {environment} from '../../environments/environment';
import {SeriesService} from './series.service';
import {ReaderService} from './reader.service';
import {BookService} from '../book-reader/_services/book.service';
import {BookChapterItem} from '../book-reader/_models/book-chapter-item';
import {Series} from '../_models/series';
import {Chapter} from '../_models/chapter';
import {MangaFormat} from '../_models/manga-format';
import {ImageService} from './image.service';

/** Same unit the EPUB reader uses: one book page = 300 words. */
export const READ_WORDS_PER_PAGE = 300;
const MIN_SECTION_WORDS = 20;
const WORDS_PER_MINUTE = 230;
const POS_KEY = 'read.pos.';

/** What the EPUB reader leaves behind on this device so other screens can show the exact page. */
export interface StoredReadPosition {
  /** Position in words from the start of the book */
  words: number;
  page: number;
  total: number;
  at: number;
}

export interface NowReading {
  series: Series;
  chapter: Chapter;
  libraryId: number;
  format: MangaFormat;
  coverUrl: string;
  page: number;
  totalPages: number;
  percent: number;
  /** Title of the chapter (table of contents entry) the reader is in, if known */
  chapterTitle: string;
  /** Minutes to the start of the next chapter, if known */
  minutesToChapterEnd: number | null;
  /** Hours to the end of the book */
  hoursLeft: number;
}

@Injectable({providedIn: 'root'})
export class ReadNowService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly seriesService = inject(SeriesService);
  private readonly readerService = inject(ReaderService);
  private readonly bookService = inject(BookService);
  private readonly imageService = inject(ImageService);
  private readonly libraryQuery = inject(ReadLibraryQuery);
  private readonly baseUrl = environment.apiUrl;

  readonly current = signal<NowReading | null>(null);
  readonly loaded = signal(false);
  readonly hasBook = computed(() => !!this.current());

  static storePosition(chapterId: number, pos: StoredReadPosition) {
    try { localStorage.setItem(POS_KEY + chapterId, JSON.stringify(pos)); } catch { /* storage blocked */ }
  }

  static readPosition(chapterId: number): StoredReadPosition | null {
    try {
      const raw = localStorage.getItem(POS_KEY + chapterId);
      return raw ? JSON.parse(raw) as StoredReadPosition : null;
    } catch { return null; }
  }

  /**
   * Loads the book you are in the middle of: the most recently read book that is started and not finished.
   * (Kavita's on-deck list drops books after a while; this matches the Library "Reading" filter and Home's Up next.)
   */
  refresh() {
    this.libraryQuery.page({filter: 'reading', sort: 'recent-read', pageSize: 1}).pipe(
      map(res => res.items[0] ?? null),
      switchMap(series => {
        if (!series) return of(null);
        return this.readerService.getCurrentChapter(series.id).pipe(
          switchMap(chapter => this.describe(series, chapter)),
        );
      }),
      catchError(() => of(null)),
    ).subscribe(now => {
      this.current.set(now);
      this.loaded.set(true);
    });
  }

  /** Where you are in one series (continue point), in real book pages. */
  forSeries(series: Series) {
    return this.readerService.getCurrentChapter(series.id).pipe(
      switchMap(chapter => this.describe(series, chapter)),
      catchError(() => of(null)),
    );
  }

  /** Opens the reader where you left off. */
  resume() {
    const now = this.current();
    if (!now) {
      this.router.navigateByUrl('/library/1');
      return;
    }
    this.router.navigate(this.readerService.getNavigationArray(now.libraryId, now.series.id, now.chapter.id, now.format));
  }

  private describe(series: Series, chapter: Chapter) {
    const base: NowReading = {
      series, chapter,
      libraryId: series.libraryId,
      format: series.format,
      coverUrl: this.imageService.getSeriesCoverImage(series.id),
      page: Math.max(1, series.pagesRead), totalPages: Math.max(1, series.pages),
      percent: series.pages > 0 ? Math.round(100 * series.pagesRead / series.pages) : 0,
      chapterTitle: '',
      minutesToChapterEnd: null,
      hoursLeft: Math.max(0, (series.avgHoursToRead || 0) * (1 - (series.pages > 0 ? series.pagesRead / series.pages : 0))),
    };

    if (series.format !== MangaFormat.EPUB) return of(base);

    return forkJoin({
      info: this.bookService.getBookInfo(chapter.id, true).pipe(catchError(() => of(null))),
      toc: this.bookService.getBookChapters(chapter.id).pipe(catchError(() => of([] as BookChapterItem[]))),
      progress: this.readerService.getProgress(chapter.id).pipe(catchError(() => of(null))),
    }).pipe(map(({info, toc, progress}) => {
      const counts = info?.sectionWordCounts;
      if (!counts || counts.length === 0) return base;

      const starts: number[] = [];
      let total = 0;
      for (const words of counts) {
        starts.push(total);
        total += words >= MIN_SECTION_WORDS ? words : READ_WORDS_PER_PAGE;
      }
      const totalPages = Math.max(1, Math.ceil(total / READ_WORDS_PER_PAGE));

      const section = Math.min(counts.length - 1, Math.max(0, progress?.pageNum ?? 0));
      let words = starts[section];
      const stored = ReadNowService.readPosition(chapter.id);
      if (stored && stored.words >= words && stored.words < (starts[section + 1] ?? total)) {
        words = stored.words; // exact position from this device, inside the section the server knows about
      }

      const page = Math.min(totalPages, Math.floor(words / READ_WORDS_PER_PAGE) + 1);

      // Table of contents: flatten, then find the entry we are in and the next one
      const flat: BookChapterItem[] = [];
      const walk = (items: BookChapterItem[]) => items.forEach(i => { flat.push(i); walk(i.children || []); });
      walk(toc || []);
      const marks = flat
        .map(i => ({title: i.title, start: starts[i.page] ?? -1}))
        .filter(m => m.start >= 0)
        .sort((a, b) => a.start - b.start);
      const inNow = [...marks].reverse().find(m => m.start <= words);
      const next = marks.find(m => m.start > words);
      const wordsToNext = (next ? next.start : total) - words;

      return {
        ...base,
        page, totalPages,
        percent: Math.round(100 * words / total),
        chapterTitle: (inNow?.title || '').trim(),
        minutesToChapterEnd: Math.max(1, Math.round(wordsToNext / WORDS_PER_MINUTE)),
        hoursLeft: (total - words) / WORDS_PER_MINUTE / 60,
      } as NowReading;
    }));
  }
}
