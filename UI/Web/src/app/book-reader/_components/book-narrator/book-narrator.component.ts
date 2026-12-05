import {
  ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, OnInit, output, signal
} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {firstValueFrom} from 'rxjs';
import {environment} from '../../../../environments/environment';

/** One piece the narrator speaks: a sentence (or a few short ones) and where it sits on the page. */
interface Chunk { text: string; range: Range; }

/** Languages read aloud can speak. */
export type NarrateLang = 'en' | 'ckb' | 'kmr';

export interface NarrateVoice { id: string; name: string; tag: string; lang: NarrateLang; }

/** Kept in step with the VOICES list in the narrate service (projects/narrate/server.py). */
export const NARRATE_VOICES: NarrateVoice[] = [
  {id: 'af_heart', name: 'Heart', tag: 'US', lang: 'en'},
  {id: 'af_bella', name: 'Bella', tag: 'US', lang: 'en'},
  {id: 'am_michael', name: 'Michael', tag: 'US', lang: 'en'},
  {id: 'am_fenrir', name: 'Fenrir', tag: 'US', lang: 'en'},
  {id: 'bf_emma', name: 'Emma', tag: 'UK', lang: 'en'},
  {id: 'bm_george', name: 'George', tag: 'UK', lang: 'en'},
  {id: 'ckb_audiobook_f', name: 'دەنگی ژن', tag: 'کتێبی دەنگی', lang: 'ckb'},
  {id: 'ckb_audiobook_m', name: 'دەنگی پیاو', tag: 'کتێبی دەنگی', lang: 'ckb'},
  {id: 'ckb_studio_m', name: 'دەنگی پیاو', tag: 'ستۆدیۆ', lang: 'ckb'},
  {id: 'kmr_berfin', name: 'Berfin', tag: 'jin', lang: 'kmr'},
  {id: 'kmr_renas', name: 'Renas', tag: 'mêr', lang: 'kmr'},
];

const DEFAULT_VOICE: Record<NarrateLang, string> = {en: 'af_heart', ckb: 'ckb_audiobook_f', kmr: 'kmr_berfin'};

const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const BLOCKS = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, dd, dt, figcaption, td, th, pre, div';
const SKIP = 'script, style, rt, rp, sup, .no-observe, [aria-hidden="true"], .sr-only, .visually-hidden';
const HIGHLIGHT = 'narration';
const ENGLISH = new Set(('the and of to a in is that it was for on with as he she his her i you be by at this ' +
  'not are from or had have but they we which were said there their been an one all would will so what').split(' '));
const KURMANJI = new Set(('û ji di de ku bi li ew ev jî ne ya yê ên wî wê min te me we ser re da bo heta lê ' +
  'hebû bû dibe kir got em hûn ez tu wan vê wê ji bo jê pê lê nav ber').split(' '));
/** Letters Sorani has and Persian/Arabic do not */
const SORANI_LETTERS = /[ەێۆڕڵڤ]/gu;

type State = 'idle' | 'loading' | 'playing' | 'paused';

/**
 * Read aloud for the book reader. Splits the visible chapter into sentences, asks the server for each one's audio
 * (Kokoro voice via /api/narrate/speak), plays them in order, highlights the sentence being read and turns pages.
 * English only for now: other languages get a short notice.
 */
@Component({
  selector: 'app-book-narrator',
  templateUrl: './book-narrator.component.html',
  styleUrl: './book-narrator.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BookNarratorComponent implements OnInit {
  private readonly http = inject(HttpClient);
  private readonly destroyRef = inject(DestroyRef);

  /** The element holding the chapter's HTML */
  contentEl = input.required<HTMLElement>();
  /** True when the reader shows the chapter in columns (pages), false when it scrolls */
  paged = input<boolean>(false);
  /** Whether there is anything after this chapter */
  canGoNext = input<boolean>(true);
  /** Reader is fetching a chapter */
  loading = input<boolean>(false);
  bookTitle = input<string>('');

  /** Turn to the next column page within the chapter */
  nextPage = output<void>();
  /** Load the next chapter */
  nextSection = output<void>();

  /** Language of the book, decided from its text when reading starts */
  lang = signal<NarrateLang>('en');
  /** false while the language came from too little text (a title page); checked again on the next chapter */
  private langSure = false;
  readonly voices = computed(() => NARRATE_VOICES.filter(v => v.lang === this.lang()));
  readonly speeds = SPEEDS;
  available = signal(false);
  open = signal(false);
  state = signal<State>('idle');
  notice = signal('');
  voice = signal(this.load('narrate.voice.en', this.load('narrate.voice', DEFAULT_VOICE.en)));
  speed = signal(Number(this.load('narrate.speed', '1')) || 1);
  settingsOpen = signal(false);

  private chunks: Chunk[] = [];
  private index = 0;
  private run = 0;
  private readonly audio = new Audio();
  private readonly urls = new Map<number, Promise<string>>();
  private waitingForChapter = false;
  /** Paused mid-sentence with the same voice, so play can continue from there */
  private resumable = false;
  private observer?: MutationObserver;
  private chapterTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    this.audio.preload = 'auto';
    this.audio.addEventListener('ended', () => {
      if (this.state() === 'playing') this.playAt(this.index + 1);
    });
    this.audio.addEventListener('error', () => {
      if (this.state() === 'playing' && this.audio.src) this.fail();
    });

    // When the reader swaps in the next chapter, carry on from its first sentence.
    effect(() => {
      const el = this.contentEl();
      this.observer?.disconnect();
      this.observer = new MutationObserver(() => {
        if (!this.waitingForChapter) {
          // Chapter changed under us (user jumped elsewhere): stop rather than read a stale page.
          const first = this.chunks[0]?.range.startContainer;
          if (this.state() !== 'idle' && first && !first.isConnected) this.stop(false);
          return;
        }
        clearTimeout(this.chapterTimer);
        this.chapterTimer = setTimeout(() => this.resumeInNewChapter(), 900);
      });
      this.observer.observe(el, {childList: true});
    });

    this.destroyRef.onDestroy(() => {
      this.observer?.disconnect();
      clearTimeout(this.chapterTimer);
      this.stop(true);
    });
  }

  ngOnInit() {
    this.http.get<{enabled: boolean}>(environment.apiUrl + 'narrate/status').subscribe({
      next: s => this.available.set(!!s?.enabled),
      error: () => this.available.set(false),
    });
  }

  /** Listen button in the reader's top bar */
  start() {
    this.open.set(true);
    this.notice.set('');
    if (this.state() === 'paused') { this.resume(); return; }
    if (this.state() !== 'idle') return;

    this.chunks = this.collect(this.contentEl());
    const found = this.detectLang(this.chunks);
    if (found === null) {
      this.chunks = [];
      this.notice.set('Read aloud works for English and Kurdish (Sorani, Kurmanji) books for now.');
      return;
    }
    this.langSure = found !== 'unsure';
    if (found !== 'unsure') {
      this.useLang(found);
      this.save(this.bookLangKey(), found);
    } else {
      // Too little text here: the language this book had last time, else a quick guess from this page.
      const known = this.load(this.bookLangKey(), '') as NarrateLang | '';
      this.useLang(known || this.guessLang(this.chunks));
    }
    if (this.chunks.length === 0) { this.toNextChapter(); return; }
    this.playAt(this.firstVisible());
  }

  toggle() {
    const s = this.state();
    if (s === 'playing' || s === 'loading') this.pause();
    else this.start();
  }

  pause() {
    this.run++;
    this.audio.pause();
    this.resumable = this.state() === 'playing';
    this.state.set('paused');
    this.setMediaState('paused');
  }

  resume() {
    if (!this.chunks.length) { this.state.set('idle'); this.start(); return; }
    // Same voice and the sentence was half-way: carry on from where it stopped.
    if (this.resumable && this.audio.src && this.audio.currentTime > 0 && !this.audio.ended) {
      const run = ++this.run;
      this.audio.playbackRate = this.speed();
      this.audio.play().then(() => {
        if (run !== this.run) return;
        this.state.set('playing');
        this.setMediaState('playing');
      }).catch(() => this.playAt(this.index));
      return;
    }
    this.playAt(this.index);
  }

  skip(step: number) {
    if (!this.chunks.length) return;
    const target = Math.max(0, Math.min(this.chunks.length, this.index + step)); // past the last one = next chapter
    this.playAt(target);
  }

  close() {
    this.stop(true);
    this.open.set(false);
    this.settingsOpen.set(false);
  }

  setVoice(id: string) {
    this.voice.set(id);
    this.save('narrate.voice.' + this.lang(), id);
    this.resumable = false;
    this.dropAudio();
    if (this.state() === 'playing' || this.state() === 'loading') this.playAt(this.index);
  }

  setSpeed(value: number) {
    this.speed.set(value);
    this.save('narrate.speed', String(value));
    this.audio.playbackRate = value;
  }

  // ---- playback ----

  private async playAt(i: number) {
    const run = ++this.run;
    this.audio.pause();
    if (i >= this.chunks.length) { this.toNextChapter(); return; }

    this.index = i;
    this.resumable = false;
    this.state.set('loading');
    this.highlight(this.chunks[i].range);
    this.keepInView(this.chunks[i].range);
    this.prefetch(i);

    try {
      const url = await this.audioFor(i);
      if (run !== this.run) return;
      this.audio.src = url;
      this.audio.playbackRate = this.speed();
      (this.audio as any).preservesPitch = true;
      await this.audio.play();
      if (run !== this.run) return;
      this.state.set('playing');
      this.setMediaState('playing');
      this.forgetBehind(i);
    } catch (e) {
      if (run !== this.run) return;
      if ((e as DOMException)?.name === 'NotAllowedError') { this.pause(); return; }
      this.fail();
    }
  }

  private stop(clearNotice: boolean) {
    this.run++;
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.waitingForChapter = false;
    this.chunks = [];
    this.index = 0;
    this.dropAudio();
    this.clearHighlight();
    this.state.set('idle');
    this.setMediaState('none');
    if (clearNotice) this.notice.set('');
  }

  private fail() {
    this.run++;
    this.audio.pause();
    this.state.set('paused');
    this.notice.set('Read aloud could not reach the voice. Tap play to try again.');
    this.dropAudio();
  }

  private toNextChapter() {
    this.clearHighlight();
    if (!this.canGoNext()) {
      this.stop(false);
      this.notice.set('End of book.');
      return;
    }
    this.waitingForChapter = true;
    this.state.set('loading');
    this.nextSection.emit();
  }

  private resumeInNewChapter() {
    if (!this.waitingForChapter) return;
    if (this.loading()) { this.chapterTimer = setTimeout(() => this.resumeInNewChapter(), 400); return; }
    this.waitingForChapter = false;
    this.dropAudio();
    this.chunks = this.collect(this.contentEl());
    if (!this.langSure) {
      const found = this.detectLang(this.chunks);
      if (found === null) { this.stop(false); this.notice.set('Read aloud works for English and Kurdish (Sorani, Kurmanji) books for now.'); return; }
      if (found !== 'unsure') { this.langSure = true; this.useLang(found); this.save(this.bookLangKey(), found); }
    }
    if (this.chunks.length === 0) { this.toNextChapter(); return; }
    this.playAt(0);
  }

  private audioFor(i: number): Promise<string> {
    let p = this.urls.get(i);
    if (!p) {
      const body = {text: this.chunks[i].text, voice: this.voice(), speed: 1};
      p = firstValueFrom(this.http.post(environment.apiUrl + 'narrate/speak', body, {responseType: 'blob'}))
        .then(blob => URL.createObjectURL(blob));
      p.catch(() => this.urls.delete(i));
      this.urls.set(i, p);
    }
    return p;
  }

  private prefetch(i: number) {
    for (let k = i + 1; k <= i + 2 && k < this.chunks.length; k++) this.audioFor(k).catch(() => {});
  }

  private forgetBehind(i: number) {
    for (const [k, p] of this.urls) {
      if (k < i - 1) { p.then(u => URL.revokeObjectURL(u)).catch(() => {}); this.urls.delete(k); }
    }
  }

  private dropAudio() {
    for (const p of this.urls.values()) p.then(u => URL.revokeObjectURL(u)).catch(() => {});
    this.urls.clear();
  }

  // ---- finding the text ----

  private collect(root: HTMLElement): Chunk[] {
    const leaves = Array.from(root.querySelectorAll<HTMLElement>(BLOCKS)).filter(el =>
      !el.closest(SKIP) && !el.querySelector(BLOCKS) && /[\p{L}\p{N}]/u.test(el.textContent ?? '') && this.shown(el));
    const chunks: Chunk[] = [];
    const lang = this.lang() === 'en' ? 'en' : this.lang() === 'ckb' ? 'ckb' : 'ku';
    const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new (Intl as any).Segmenter(lang, {granularity: 'sentence'}) : null;

    for (const el of leaves) {
      const nodes: {node: Text; start: number}[] = [];
      let text = '';
      let gap = false; // a line break or a block-like box sits between the last text and the next
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
        acceptNode: n => (n.nodeType === Node.ELEMENT_NODE && (n as Element).matches(SKIP)) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
      });
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (n.nodeType === Node.ELEMENT_NODE) {
          if ((n as Element).tagName === 'BR' || getComputedStyle(n as Element).display !== 'inline') gap = true;
          continue;
        }
        const t = n as Text;
        // The added space belongs to no text node, so ranges still map onto the page exactly.
        if (gap && text && !/\s$/.test(text) && !/^\s/.test(t.data)) text += ' ';
        gap = false;
        nodes.push({node: t, start: text.length});
        text += t.data;
      }
      if (!nodes.length) continue;

      const spans: [number, number][] = [];
      if (segmenter) {
        for (const s of segmenter.segment(text)) spans.push([s.index, s.index + s.segment.length]);
      } else {
        spans.push([0, text.length]);
      }

      // Join very short sentences to the next one; split very long ones at commas/semicolons.
      const pieces: [number, number][] = [];
      for (const [a, b] of spans) {
        const prev = pieces[pieces.length - 1];
        if (prev && text.slice(prev[0], prev[1]).trim().length < 30 && b - prev[0] < 400) { prev[1] = b; continue; }
        pieces.push(...this.splitLong(text, a, b));
      }

      for (const [a, b] of pieces) {
        const raw = text.slice(a, b);
        const spoken = raw.replace(/\s+/g, ' ').trim();
        if (!/[\p{L}\p{N}]/u.test(spoken)) continue;
        const lead = raw.length - raw.trimStart().length;
        const trail = raw.length - raw.trimEnd().length;
        const range = this.rangeFor(nodes, a + lead, b - trail);
        if (range) chunks.push({text: spoken, range});
      }
    }
    return chunks;
  }

  private splitLong(text: string, a: number, b: number): [number, number][] {
    const out: [number, number][] = [];
    let start = a;
    while (b - start > 400) {
      const window = text.slice(start, start + 400);
      let cut = Math.max(window.lastIndexOf('; '), window.lastIndexOf(', '), window.lastIndexOf(' — '),
        window.lastIndexOf('، '), window.lastIndexOf('؛ '));
      if (cut < 120) cut = window.lastIndexOf(' ');
      if (cut < 60) cut = 400;
      out.push([start, start + cut + 1]);
      start = start + cut + 1;
    }
    out.push([start, b]);
    return out;
  }

  private rangeFor(nodes: {node: Text; start: number}[], from: number, to: number): Range | null {
    const find = (pos: number, end: boolean) => {
      for (let k = nodes.length - 1; k >= 0; k--) {
        const n = nodes[k];
        if (end ? pos > n.start : pos >= n.start) return {node: n.node, offset: Math.min(pos - n.start, n.node.length)};
      }
      return null;
    };
    const s = find(from, false), e = find(to, true);
    if (!s || !e) return null;
    const r = document.createRange();
    r.setStart(s.node, s.offset);
    r.setEnd(e.node, e.offset);
    return r;
  }

  /**
   * English, Sorani (Arabic script with Sorani letters) or Kurmanji (Latin script, Kurmanji small words).
   * null = something else (Persian, Arabic, Turkish...). 'unsure' = too little text to judge (title page, short section).
   */
  /** Switch language and its voice; sentences are split again with that language's rules */
  private useLang(lang: NarrateLang) {
    if (lang === this.lang()) return;
    this.lang.set(lang);
    this.voice.set(this.load('narrate.voice.' + lang, DEFAULT_VOICE[lang]));
    this.dropAudio();
    this.chunks = this.collect(this.contentEl());
  }

  private bookLangKey() { return 'narrate.lang.' + (this.bookTitle() || 'unknown').slice(0, 80); }

  /** Best guess from a little text: Sorani letters, or more Kurmanji than English small words */
  private guessLang(chunks: Chunk[]): NarrateLang {
    const text = chunks.map(c => c.text).join(' ');
    if ((text.match(SORANI_LETTERS) ?? []).length > 0) return 'ckb';
    const words = text.toLowerCase().match(/[\p{L}']+/gu) ?? [];
    const k = words.filter(w => KURMANJI.has(w)).length, e = words.filter(w => ENGLISH.has(w)).length;
    return k > e ? 'kmr' : e > k ? 'en' : this.lang();
  }

  /** Visible on screen (not a screen-reader-only note or a collapsed box) */
  private shown(el: HTMLElement) {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 && r.height <= 1) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  private detectLang(chunks: Chunk[]): NarrateLang | null | 'unsure' {
    const text = chunks.slice(0, 120).map(c => c.text).join(' ');
    const arabic = (text.match(/\p{Script=Arabic}/gu) ?? []).length;
    const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
    if (arabic + latin < 300) return 'unsure';
    if (arabic > latin) {
      const sorani = (text.match(SORANI_LETTERS) ?? []).length;
      return sorani / arabic >= 0.02 ? 'ckb' : null;
    }
    const words = (text.toLowerCase().match(/[\p{L}']+/gu) ?? []).slice(0, 600);
    if (words.length < 60) return 'unsure';
    const share = (set: Set<string>) => words.filter(w => set.has(w)).length / words.length;
    const en = share(ENGLISH), kmr = share(KURMANJI);
    if (en >= 0.15 && en >= kmr) return 'en';
    if (kmr >= 0.15) return 'kmr'; // Zazaki scores ~0.12 on this list; keep it out
    return null;
  }

  private firstVisible() {
    const view = this.viewRect();
    const i = this.chunks.findIndex(c => {
      const r = c.range.getClientRects()[0] ?? c.range.getBoundingClientRect();
      return r.width + r.height > 0 && r.bottom > view.top && r.top < view.bottom && r.right > view.left && r.left < view.right;
    });
    return Math.max(0, i);
  }

  // ---- following along ----

  private viewRect() {
    const box = this.contentEl().getBoundingClientRect();
    return {
      top: Math.max(box.top, 0), bottom: Math.min(box.bottom, window.innerHeight),
      left: Math.max(box.left, 0), right: Math.min(box.right, window.innerWidth),
    };
  }

  private keepInView(range: Range, tries = 0) {
    const r = range.getClientRects()[0] ?? range.getBoundingClientRect();
    if (!r || r.width + r.height === 0) return;
    const view = this.viewRect();
    if (this.paged()) {
      // Off the page on either side: right-to-left books (Sorani) run their columns the other way.
      if ((r.left >= view.right - 2 || r.right <= view.left + 2) && tries < 4) {
        this.nextPage.emit();
        setTimeout(() => this.keepInView(range, tries + 1), 450);
      }
      return;
    }
    const margin = 96;
    if (r.top < view.top + margin || r.bottom > window.innerHeight - 220) { // 220px = player + bottom bar
      const el = range.startContainer.parentElement;
      el?.scrollIntoView({block: 'center', behavior: 'smooth'});
    }
  }

  private highlight(range: Range) {
    const css = (window as any).CSS;
    if (!css?.highlights || typeof (window as any).Highlight === 'undefined') return;
    css.highlights.set(HIGHLIGHT, new (window as any).Highlight(range));
  }

  private clearHighlight() {
    (window as any).CSS?.highlights?.delete(HIGHLIGHT);
  }

  // ---- lock screen / headphone controls ----

  private setMediaState(s: 'playing' | 'paused' | 'none') {
    const ms = (navigator as any).mediaSession;
    if (!ms) return;
    ms.playbackState = s;
    if (s === 'none') return;
    if (typeof (window as any).MediaMetadata !== 'undefined') {
      ms.metadata = new (window as any).MediaMetadata({title: this.bookTitle() || 'Reading'});
    }
    ms.setActionHandler('play', () => this.start());
    ms.setActionHandler('pause', () => this.pause());
    ms.setActionHandler('nexttrack', () => this.skip(1));
    ms.setActionHandler('previoustrack', () => this.skip(-1));
  }

  private load(key: string, fallback: string) {
    try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
  }

  private save(key: string, value: string) {
    try { localStorage.setItem(key, value); } catch { /* private mode */ }
  }

  speedLabel(v: number) { return (Number.isInteger(v) ? v.toFixed(1) : String(v)) + '×'; }
}
