import {ChangeDetectionStrategy, Component, computed, ElementRef, inject, OnDestroy, OnInit, signal, viewChild} from '@angular/core';
import {HttpClient, HttpParams} from '@angular/common/http';
import {RouterLink} from '@angular/router';
import {environment} from 'src/environments/environment';
import {AccountService} from '../../../_services/account.service';
import {NowReading, READ_WORDS_PER_PAGE, ReadNowService} from '../../../_services/read-now.service';
import {ReadingHistoryItem} from '../../../_models/stats/reading-history-item';

interface ActivityDay { date: string; totalTimeReadingSeconds: number; totalPages: number; totalWords: number; }
interface LogLane { name: string; spans: { left: number; width: number; now: boolean }[]; }

const GOAL_KEY = 'read.goal.pages';
const GOALS = [10, 20, 30, 40, 60, 80];

/**
 * Top of the home screen: greeting, today's read, this week, today's goal, reading log.
 */
@Component({
  selector: 'app-today',
  imports: [RouterLink],
  templateUrl: './today.component.html',
  styleUrl: './today.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TodayComponent implements OnInit, OnDestroy {
  private readonly http = inject(HttpClient);
  private readonly accountService = inject(AccountService);
  protected readonly readNow = inject(ReadNowService);
  private readonly baseUrl = environment.apiUrl;

  private readonly callCard = viewChild<ElementRef<HTMLElement>>('callCard');
  private observer?: IntersectionObserver;

  protected readonly folded = signal(false);
  protected readonly days = signal<ActivityDay[]>([]);
  protected readonly log = signal<ReadingHistoryItem[]>([]);
  protected readonly goal = signal(this.loadGoal());

  protected readonly now = this.readNow.current;
  protected readonly name = computed(() => {
    const u = this.accountService.currentUser()?.username || '';
    return u ? u.charAt(0).toUpperCase() + u.slice(1) : '';
  });

  protected readonly greeting = computed(() => {
    const h = new Date().getHours();
    if (h < 5) return 'Good night';
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  });

  protected readonly dateLabel = new Date().toLocaleDateString(undefined, {weekday: 'short', day: 'numeric', month: 'short'});

  /** Pages per day for the current week, Monday first */
  protected readonly week = computed(() => {
    const byDate = new Map(this.days().map(d => [d.date.substring(0, 10), d]));
    const today = new Date();
    const monday = new Date(today);
    monday.setDate(today.getDate() - ((today.getDay() + 6) % 7));
    const out: { label: string; pages: number; isToday: boolean; future: boolean }[] = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const key = this.isoDay(d);
      out.push({
        label: 'MTWTFSS'[i],
        pages: this.pagesOf(byDate.get(key)),
        isToday: key === this.isoDay(today),
        future: d > today,
      });
    }
    return out;
  });
  protected readonly weekTotal = computed(() => this.week().reduce((a, d) => a + d.pages, 0));
  protected readonly weekMax = computed(() => Math.max(1, ...this.week().map(d => d.pages)));
  protected readonly todayPages = computed(() => this.week().find(d => d.isToday)?.pages ?? 0);
  protected readonly goalPercent = computed(() => Math.min(100, Math.round(100 * this.todayPages() / this.goal())));

  /** Days in a row with any reading, ending today (or yesterday, if today has none yet) */
  protected readonly streak = computed(() => {
    const read = new Set(this.days().filter(d => this.pagesOf(d) > 0).map(d => d.date.substring(0, 10)));
    const d = new Date();
    if (!read.has(this.isoDay(d))) d.setDate(d.getDate() - 1);
    let n = 0;
    while (read.has(this.isoDay(d))) { n++; d.setDate(d.getDate() - 1); }
    return n;
  });

  /** One lane per book read in the last 24 hours */
  protected readonly lanes = computed<LogLane[]>(() => {
    const end = Date.now();
    const start = end - 24 * 3600 * 1000;
    const byBook = new Map<string, LogLane>();
    for (const item of this.log()) {
      const s = Date.parse(item.startTimeUtc.endsWith('Z') ? item.startTimeUtc : item.startTimeUtc + 'Z');
      const e = Date.parse(item.endTimeUtc.endsWith('Z') ? item.endTimeUtc : item.endTimeUtc + 'Z');
      if (isNaN(s) || e < start) continue;
      const lane = byBook.get(item.seriesName) ?? {name: item.seriesName, spans: []};
      const left = Math.max(0, (s - start) / (end - start)) * 100;
      const width = Math.max(1.2, (Math.min(e, end) - Math.max(s, start)) / (end - start) * 100);
      lane.spans.push({left, width, now: item.seriesId === this.now()?.series.id});
      byBook.set(item.seriesName, lane);
    }
    return [...byBook.values()].slice(0, 4);
  });
  protected readonly logMinutes = computed(() => Math.round(this.log()
    .filter(i => Date.parse(i.endTimeUtc + (i.endTimeUtc.endsWith('Z') ? '' : 'Z')) > Date.now() - 24 * 3600 * 1000)
    .reduce((a, i) => a + (i.durationSeconds || 0), 0) / 60));
  protected readonly logTicks = computed(() => {
    const out: string[] = [];
    const t = new Date(Date.now() - 24 * 3600 * 1000);
    for (let i = 0; i < 4; i++) {
      out.push(t.toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'}));
      t.setHours(t.getHours() + 8);
    }
    out.push('now');
    return out;
  });

  /** Second line of the greeting: what today's reading looks like, in plain words */
  protected readonly greetLine = computed(() => {
    const n = this.now();
    if (!n) return this.readNow.loaded() ? 'What will you read today?' : '';
    const mins = n.minutesToChapterEnd;
    if (mins !== null && mins <= 45) return `${mins} minutes finishes this chapter.`;
    if (n.percent >= 97) return 'You are on the last pages.';
    return `Page ${n.page} of ${n.totalPages}. Pick up where you stopped.`;
  });

  /** One short instruction, like a verdict */
  protected readonly verdict = computed(() => {
    const n = this.now();
    if (!n) return {head: 'Pick a book', sub: 'Nothing open yet. Start one from the library.'};
    if (n.percent >= 97) return {head: 'Finish it', sub: 'A few pages to the end.'};
    if (n.percent <= 1) return {head: 'Start it', sub: n.chapterTitle || 'From the first page.'};
    const mins = n.minutesToChapterEnd;
    const where = n.chapterTitle ? n.chapterTitle : `Page ${n.page}`;
    if (mins !== null && mins <= 45) return {head: 'Finish the chapter', sub: `${where} · ${mins} min left`};
    return {head: 'Keep going', sub: mins !== null ? `${where} · ${mins} min to the next chapter` : where};
  });

  ngOnInit() {
    this.readNow.refresh();
    const userId = this.accountService.currentUser()?.id;
    if (!userId) return;

    const year = new Date().getFullYear();
    this.http.get<Record<string, ActivityDay>>(this.baseUrl + `stats/reading-activity?year=${year}&userId=${userId}`)
      .subscribe({next: res => this.days.set(Object.values(res || {})), error: () => this.days.set([])});

    const params = new HttpParams()
      .set('userId', userId)
      .set('startDate', new Date(Date.now() - 24 * 3600 * 1000).toISOString())
      .set('endDate', new Date().toISOString())
      .set('timeZoneId', Intl.DateTimeFormat().resolvedOptions().timeZone)
      .set('pageNumber', 1).set('pageSize', 50);
    this.http.get<ReadingHistoryItem[]>(this.baseUrl + 'stats/reading-history', {params})
      .subscribe({next: res => this.log.set(res || []), error: () => this.log.set([])});

    queueMicrotask(() => this.watchFold());
  }

  ngOnDestroy() {
    this.observer?.disconnect();
  }

  protected resume() {
    this.readNow.resume();
  }

  protected nextGoal() {
    const i = GOALS.indexOf(this.goal());
    const next = GOALS[(i + 1) % GOALS.length];
    this.goal.set(next);
    try { localStorage.setItem(GOAL_KEY, String(next)); } catch { /* storage blocked */ }
  }

  protected hours(n: NowReading) {
    const h = n.hoursLeft;
    if (h < 1) return `~${Math.max(1, Math.round(h * 60))} min to the end`;
    return `~${Math.round(h)} h to the end`;
  }

  private watchFold() {
    const el = this.callCard()?.nativeElement;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(([e]) => this.folded.set(!e.isIntersecting && e.boundingClientRect.top < 0), {threshold: 0});
    this.observer.observe(el);
  }

  private pagesOf(d: ActivityDay | undefined) {
    if (!d) return 0;
    return d.totalWords > 0 ? Math.round(d.totalWords / READ_WORDS_PER_PAGE) : d.totalPages;
  }

  private isoDay(d: Date) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  private loadGoal() {
    try {
      const v = parseInt(localStorage.getItem(GOAL_KEY) || '', 10);
      return GOALS.includes(v) ? v : 40;
    } catch { return 40; }
  }
}
