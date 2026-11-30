import {ChangeDetectionStrategy, Component, computed, inject, OnInit, signal} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {RouterLink} from '@angular/router';
import {environment} from '../../../../environments/environment';
import {AccountService} from '../../../_services/account.service';
import {READ_WORDS_PER_PAGE, ReadNowService} from '../../../_services/read-now.service';
import {SeriesService} from '../../../_services/series.service';
import {ImageService} from '../../../_services/image.service';
import {Series} from '../../../_models/series';
import {ReadLibraryQuery} from '../../../_services/read-library.query';

interface ActivityDay { date: string; totalTimeReadingSeconds: number; totalPages: number; totalWords: number; }

/**
 * Home: get back into your book (one card), then the other books you started, then one line of numbers.
 */
@Component({
  selector: 'app-today',
  imports: [RouterLink],
  templateUrl: './today.component.html',
  styleUrl: './today.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TodayComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly accountService = inject(AccountService);
  private readonly seriesService = inject(SeriesService);
  private readonly libraryQuery = inject(ReadLibraryQuery);
  protected readonly imageService = inject(ImageService);
  protected readonly readNow = inject(ReadNowService);
  private readonly baseUrl = environment.apiUrl;

  protected readonly now = this.readNow.current;
  protected readonly started = signal<Series[]>([]);
  protected readonly recent = signal<Series[]>([]);
  protected readonly days = signal<ActivityDay[]>([]);
  protected readonly finished = signal<number | null>(null);

  /** Books you started, other than the one in the card */
  protected readonly upNext = computed(() => this.started().filter(s => s.id !== this.now()?.series.id).slice(0, 8));

  protected readonly weekPages = computed(() => {
    const today = new Date();
    const monday = new Date(today);
    monday.setHours(0, 0, 0, 0);
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    return this.days()
      .filter(d => new Date(d.date.substring(0, 10) + 'T00:00:00') >= monday)
      .reduce((a, d) => a + this.pagesOf(d), 0);
  });

  protected readonly streak = computed(() => {
    const read = new Set(this.days().filter(d => this.pagesOf(d) > 0).map(d => d.date.substring(0, 10)));
    const d = new Date();
    if (!read.has(this.isoDay(d))) d.setDate(d.getDate() - 1);
    let n = 0;
    while (read.has(this.isoDay(d))) { n++; d.setDate(d.getDate() - 1); }
    return n;
  });

  ngOnInit() {
    this.readNow.refresh();
    this.libraryQuery.page({filter: 'reading', sort: 'recent-read', pageSize: 10}).subscribe({next: r => this.started.set(r.items), error: () => this.started.set([])});
    this.libraryQuery.page({sort: 'added', pageSize: 8}).subscribe({next: r => this.recent.set(r.items), error: () => {}});
    this.libraryQuery.count({filter: 'finished'}).subscribe({next: n => this.finished.set(n), error: () => {}});

    const userId = this.accountService.currentUser()?.id;
    if (userId) {
      this.http.get<Record<string, ActivityDay>>(this.baseUrl + `stats/reading-activity?year=${new Date().getFullYear()}&userId=${userId}`)
        .subscribe({next: res => this.days.set(Object.values(res || {})), error: () => {}});
    }
  }

  protected percent(s: Series) {
    return s.pages > 0 ? Math.round(100 * s.pagesRead / s.pages) : 0;
  }

  protected hoursLeft(h: number) {
    return h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${Math.round(h)} h`;
  }

  private pagesOf(d: ActivityDay | undefined) {
    if (!d) return 0;
    return d.totalWords > 0 ? Math.round(d.totalWords / READ_WORDS_PER_PAGE) : d.totalPages;
  }

  private isoDay(d: Date) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
}
