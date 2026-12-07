import {
  ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, input, OnInit, output, signal
} from '@angular/core';
import {HttpClient} from '@angular/common/http';
import {firstValueFrom} from 'rxjs';
import {environment} from '../../../../environments/environment';

/**
 * One piece the narrator speaks: a sentence (or a few short ones) and where it sits on the page.
 * Several ranges because in a PDF the reading order can differ from the order of the boxes on the page.
 */
interface Chunk { text: string; ranges: Range[]; }

/** A run of text in reading order, mapped back to the text node it came from */
interface Piece { node: Text; start: number; }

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
/**
 * Common Sorani words as they come out of PDFs set in the old "Ali-K" fonts (ة for ە, ؤ for ۆ, ك for ک).
 * Arabic text almost never has these as whole words. The narrate service converts such text to Unicode before speaking.
 */
const SORANI_LEGACY = new Set(['لة', 'بة', 'كة', 'ئةو', 'بؤ', 'ئةم', 'وة', 'دةكات', 'ئةوة', 'لةو', 'نية', 'دةبيَت', 'هةية', 'بوو']);
const NOT_ENGLISH_OR_KURDISH = 'Read aloud works for English and Kurdish (Sorani, Kurmanji) books for now.';

type State = 'idle' | 'loading' | 'playing' | 'paused';

/** Text from a broken font: lots of symbols that are not letters, digits or normal punctuation ("@@ çbØóï£...") */
function looksGarbled(t: string): boolean {
  const chars = t.replace(/\s/g, '');
  if (chars.length < 8) return false;
  const odd = (chars.match(/[^\p{L}\p{N}\p{M}.,;:!?'"“”‘’«»()\[\]\-–—\/%،؛؟٪…*]/gu) ?? []).length;
  return odd / chars.length > 0.12;
}

/** Spoken text: plain letters (ligatures, Arabic presentation forms), no stretching marks, no space before a comma */
function forSpeech(raw: string, pdf: boolean): string {
  let t = raw.normalize('NFKC').replace(/ـ/g, '');
  if (pdf) t = t.replace(/(\p{L})[-­]\s+(\p{Ll})/gu, '$1$2'); // word broken over a line: "exam- ple"
  return t.replace(/\s+/g, ' ').trim();
}

/**
 * Read aloud for the book and PDF readers. Splits the chapter (or PDF page) into sentences, asks the server for each
 * one's audio (/api/narrate/speak), plays them in order, highlights the sentence being read and turns pages.
 * English, Sorani and Kurmanji; other languages get a short notice.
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

  /** EPUB: the element holding the chapter's HTML */
  contentEl = input<HTMLElement | null>(null);
  /**
   * PDF: show page n and give back its text layer once drawn (null = the page has no text, e.g. a scan).
   * Set by the PDF reader; when set, the narrator reads page by page instead of chapter by chapter.
   */
  pdfPage = input<((page: number) => Promise<HTMLElement | null>) | null>(null);
  /** PDF: page the reader is on when Listen is pressed (1-based) */
  startPage = input<number>(1);
  /** PDF: number of pages */
  pageCount = input<number>(0);
  /** True when the reader shows the chapter in columns (pages), false when it scrolls */
  paged = input<boolean>(false);
  /** Whether there is anything after this chapter */
  canGoNext = input<boolean>(true);
  /** Reader is fetching a chapter */
  loading = input<boolean>(false);
  bookTitle = input<string>('');
  /** The book's language from its own data (EPUB dc:language), used when a page has too little text to tell */
  bookLang = input<string>('');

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
  /** PDF: page being read and its text layer */
  private page = 0;
  private pdfRoot: HTMLElement | null = null;
  /** PDF: pages in a row with no text, and whether anything was read since Listen */
  private emptyRun = 0;
  private spokeAny = false;
  /** PDF: lines skipped as broken-font symbols on the last page collected, and pages in a row that were only that */
  private garbledLines = 0;
  private garbledRun = 0;

  constructor() {
    this.audio.preload = 'auto';
    this.audio.addEventListener('ended', () => {
      if (this.state() === 'playing') this.playAt(this.index + 1);
    });
    this.audio.addEventListener('error', () => {
      if (this.state() === 'playing' && this.audio.src) this.fail();
    });

    // EPUB: when the reader swaps in the next chapter, carry on from its first sentence.
    effect(() => {
      const el = this.contentEl();
      this.observer?.disconnect();
      if (!el || this.pdfPage()) return;
      this.observer = new MutationObserver(() => {
        if (!this.waitingForChapter) {
          // Chapter changed under us (user jumped elsewhere): stop rather than read a stale page.
          const first = this.chunks[0]?.ranges[0]?.startContainer;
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

    if (this.pdfPage()) { this.startPdf(); return; }
    this.chunks = this.collect(this.root());
    this.begin(true);
  }

  /** PDF: read from the page the reader is on */
  private async startPdf() {
    const run = ++this.run;
    this.page = Math.max(1, this.startPage() || 1);
    this.emptyRun = 0;
    this.spokeAny = false;
    this.state.set('loading');
    this.pdfRoot = await this.pdfPage()!(this.page);
    if (run !== this.run) return;
    this.chunks = this.collect(this.root());
    this.begin(true);
  }

  /** Decide the language from the text found, then play (or move on if this page/chapter has no text) */
  private begin(fromView: boolean) {
    const found = this.detectLang(this.chunks);
    if (found === null) {
      this.stop(false);
      this.notice.set(this.pdfPage()
        ? 'Read aloud can only read English and Kurdish text, and this PDF\'s text is something else or in an old font it cannot read.'
        : NOT_ENGLISH_OR_KURDISH);
      return;
    }
    this.langSure = found !== 'unsure';
    if (found !== 'unsure') {
      this.useLang(found);
      this.save(this.bookLangKey(), found);
    } else {
      // Too little text here: the language this book had last time, else a quick guess from this page.
      const known = this.load(this.bookLangKey(), '') as NarrateLang | '';
      this.useLang(known || this.langFromBook() || this.guessLang(this.chunks));
    }
    if (this.chunks.length === 0) { this.toNextChapter(); return; }
    this.playAt(fromView ? this.firstVisible() : 0);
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
    this.highlight(this.chunks[i].ranges);
    this.keepInView(this.chunks[i].ranges[0]);
    this.prefetch(i);

    try {
      const url = await this.audioFor(i);
      if (run !== this.run) return;
      this.audio.src = url;
      this.audio.playbackRate = this.speed();
      (this.audio as any).preservesPitch = true;
      await this.audio.play();
      if (run !== this.run) return;
      this.spokeAny = true;
      this.emptyRun = 0;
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
    this.pdfRoot = null;
    this.emptyRun = 0;
    this.garbledRun = 0;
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
    const pdf = this.pdfPage();
    if (pdf ? this.page >= this.pageCount() : !this.canGoNext()) {
      this.stop(false);
      this.notice.set('End of book.');
      return;
    }
    this.waitingForChapter = true;
    this.state.set('loading');
    if (!pdf) { this.nextSection.emit(); return; }

    // PDF: next page. A run of pages with no text means a scan (or picture pages): stop rather than flip through it.
    if (this.chunks.length === 0) {
      this.emptyRun++;
      if (this.garbledLines > 0) this.garbledRun++;
    }
    if (!this.spokeAny && this.garbledRun >= 3) {
      this.stop(false);
      this.notice.set('This PDF\'s text is in an old font that comes out as symbols, so it cannot be read aloud.');
      return;
    }
    if (this.emptyRun >= (this.spokeAny ? 30 : 15)) { // empty pages are checked without drawing them, so this is quick
      this.stop(false);
      this.notice.set(this.spokeAny
        ? 'The next pages have no text to read (pictures or scanned pages).'
        : 'This PDF has no text to read: its pages are scanned images.');
      return;
    }
    const run = this.run;
    this.page++;
    pdf(this.page).then(el => {
      if (run !== this.run || !this.waitingForChapter) return;
      this.pdfRoot = el;
      this.resumeInNewChapter();
    });
  }

  private resumeInNewChapter() {
    if (!this.waitingForChapter) return;
    if (this.loading()) { this.chapterTimer = setTimeout(() => this.resumeInNewChapter(), 400); return; }
    this.waitingForChapter = false;
    this.dropAudio();
    this.chunks = this.collect(this.root());
    if (!this.langSure && this.chunks.length) {
      const found = this.detectLang(this.chunks);
      if (found === null) { this.stop(false); this.notice.set(NOT_ENGLISH_OR_KURDISH); return; }
      if (found !== 'unsure') { this.langSure = true; this.useLang(found); this.save(this.bookLangKey(), found); }
    }
    if (this.chunks.length === 0) { this.toNextChapter(); return; }
    this.playAt(0);
  }

  /** What is being read: the EPUB chapter, or the PDF page's text layer */
  private root(): HTMLElement | null {
    return this.pdfPage() ? this.pdfRoot : this.contentEl();
  }

  private audioFor(i: number): Promise<string> {
    let p = this.urls.get(i);
    if (!p) {
      const body = {text: this.chunks[i].text, voice: this.voiceFor(this.chunks[i].text), speed: 1};
      p = firstValueFrom(this.http.post(environment.apiUrl + 'narrate/speak', body, {responseType: 'blob'}))
        .then(blob => URL.createObjectURL(blob));
      p.catch(() => this.urls.delete(i));
      this.urls.set(i, p);
    }
    return p;
  }

  /**
   * The book's voice, unless this sentence is in the other script: a Latin-letter line in a Sorani book (a journal
   * header, a quote) goes to the Kurmanji or English voice, a Sorani line in a Latin-script book to the Sorani voice.
   */
  private voiceFor(text: string): string {
    const arabic = (text.match(/\p{Script=Arabic}/gu) ?? []).length;
    const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
    const use = (lang: NarrateLang) => lang === this.lang() ? this.voice() : this.load('narrate.voice.' + lang, DEFAULT_VOICE[lang]);
    if (latin > arabic) {
      const words = text.toLowerCase().replace(/ı|\u0307/g, m => m === 'ı' ? 'i' : '').match(/[\p{L}']+/gu) ?? [];
      const kmr = words.filter(w => KURMANJI.has(w)).length + (/[êîû]/i.test(text) ? 1 : 0);
      const en = words.filter(w => ENGLISH.has(w)).length;
      if (kmr > en) return use('kmr');
      if (en > kmr) return use('en');
      return this.lang() === 'ckb' ? use('en') : this.voice();
    }
    if (this.lang() !== 'ckb' && arabic > latin) {
      const sorani = (text.match(SORANI_LETTERS) ?? []).length > 0 || text.split(/\s+/).some(w => SORANI_LEGACY.has(w));
      if (sorani) return use('ckb');
    }
    return this.voice();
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

  private collect(root: HTMLElement | null): Chunk[] {
    if (!root) return [];
    const pdf = !!this.pdfPage();
    this.garbledLines = 0;
    // A PDF text layer is one block: positioned spans, with <br> at line ends.
    const leaves = pdf ? [root] : Array.from(root.querySelectorAll<HTMLElement>(BLOCKS)).filter(el =>
      !el.closest(SKIP) && !el.querySelector(BLOCKS) && /[\p{L}\p{N}]/u.test(el.textContent ?? '') && this.shown(el));
    const chunks: Chunk[] = [];
    const lang = this.lang() === 'en' ? 'en' : this.lang() === 'ckb' ? 'ckb' : 'ku';
    const segmenter = typeof Intl !== 'undefined' && 'Segmenter' in Intl
      ? new (Intl as any).Segmenter(lang, {granularity: 'sentence'}) : null;

    for (const el of leaves) {
      const {nodes, text} = pdf ? this.pdfText(el) : this.htmlText(el);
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

      for (const [a, b] of pieces.flatMap(([a, b]) => this.splitScripts(text, a, b))) {
        const raw = text.slice(a, b);
        const spoken = forSpeech(raw, pdf);
        // PDF: a line of only numbers is a page number or a footnote mark, not worth saying
        if (!(pdf ? /\p{L}/u : /[\p{L}\p{N}]/u).test(spoken)) continue;
        if (pdf && looksGarbled(spoken)) { this.garbledLines++; continue; }
        const lead = raw.length - raw.trimStart().length;
        const trail = raw.length - raw.trimEnd().length;
        const ranges = this.rangesFor(nodes, a + lead, b - trail);
        if (ranges.length) chunks.push({text: spoken, ranges});
      }
    }
    return chunks;
  }

  /**
   * A sentence with a Sorani run and a Latin run ("یەدوڵاڵ پەشابادی Citation/Atıf ...") is cut where the script changes,
   * so each part is read by a voice for its own script. Runs of fewer than two words stay with their neighbour.
   */
  private splitScripts(text: string, a: number, b: number): [number, number][] {
    type Run = {s: 'ar' | 'la'; from: number; to: number; words: number};
    const runs: Run[] = [];
    const re = /\S+/g;
    re.lastIndex = a;
    for (let m = re.exec(text); m && m.index < b; m = re.exec(text)) {
      const w = m[0];
      const ar = (w.match(/\p{Script=Arabic}/gu) ?? []).length, la = (w.match(/\p{Script=Latin}/gu) ?? []).length;
      const end = Math.min(b, m.index + w.length);
      const last = runs[runs.length - 1];
      if (!ar && !la) { if (last) last.to = end; continue; } // numbers, marks: stay with the run before
      const s = ar >= la ? 'ar' : 'la';
      if (last && last.s === s) { last.to = end; last.words++; }
      else runs.push({s, from: m.index, to: end, words: 1});
    }
    // fold short runs into the one before (or after, at the start)
    for (let i = 0; i < runs.length && runs.length > 1;) {
      if (runs[i].words >= 2) { i++; continue; }
      const into = i > 0 ? runs[i - 1] : runs[i + 1];
      into.from = Math.min(into.from, runs[i].from); into.to = Math.max(into.to, runs[i].to); into.words += runs[i].words;
      runs.splice(i, 1);
      for (let j = 1; j < runs.length;) { if (runs[j].s === runs[j - 1].s) { runs[j - 1].to = runs[j].to; runs[j - 1].words += runs[j].words; runs.splice(j, 1); } else j++; }
      i = 0;
    }
    if (runs.length < 2) return [[a, b]];
    return runs.map((r, i) => [i === 0 ? a : r.from, i === runs.length - 1 ? b : runs[i + 1].from] as [number, number]);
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

  /** EPUB/HTML: text in page order; a space is added where a line break or a block box sits between two texts */
  private htmlText(el: HTMLElement): {nodes: Piece[]; text: string} {
    const nodes: Piece[] = [];
    let text = '';
    let gap = false;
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
    return {nodes, text};
  }

  /**
   * PDF text layer: boxes in the PDF's own order (that keeps columns right), but each run of boxes on one line is put in
   * reading order by position: right to left when the line is Arabic script, since many Sorani PDFs list a line's words
   * left to right. A space goes wherever two boxes do not touch (old-font PDFs place every word without spaces).
   */
  private pdfText(el: HTMLElement): {nodes: Piece[]; text: string} {
    type Box = {node: Text; r: DOMRect};
    const boxes: Box[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      if (!n.data.trim() && !/\s/.test(n.data)) continue;
      const rr = document.createRange();
      rr.selectNodeContents(n);
      const r = rr.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      boxes.push({node: n, r});
    }
    // lines = runs of consecutive boxes whose vertical centres are close
    const lines: Box[][] = [];
    for (const b of boxes) {
      const line = lines[lines.length - 1];
      const last = line?.[line.length - 1];
      const mid = (x: DOMRect) => x.top + x.height / 2;
      if (last && Math.abs(mid(b.r) - mid(last.r)) < Math.min(b.r.height, last.r.height) * 0.5) line.push(b);
      else lines.push([b]);
    }
    const nodes: Piece[] = [];
    let text = '';
    for (const line of this.layoutOrder(lines)) {
      const s = line.map(b => b.node.data).join('');
      const rtl = (s.match(/\p{Script=Arabic}/gu) ?? []).length > (s.match(/\p{Script=Latin}/gu) ?? []).length;
      const ordered = [...line].sort((a, b) => rtl ? b.r.right - a.r.right : a.r.left - b.r.left);
      let prev: Box | null = null;
      for (const b of ordered) {
        const apart = prev ? (rtl ? prev.r.left - b.r.right : b.r.left - prev.r.right) > b.r.height * 0.15 : true;
        if (text && apart && !/\s$/.test(text) && !/^\s/.test(b.node.data)) text += ' ';
        nodes.push({node: b.node, start: text.length});
        text += b.node.data;
        prev = b;
      }
    }
    return {nodes, text};
  }

  /**
   * Designed pages (flyers, covers, forms) often store their text frames in any order. Consecutive lines that sit one
   * under the other form a block; a block comes after any block above it that it overlaps sideways, and after a block
   * beside it on the reading side. Where layout says nothing (two columns' lower and upper paragraphs) the PDF's own
   * order decides, which keeps columns right.
   */
  private layoutOrder<T extends {r: DOMRect}>(lines: T[][]): T[][] {
    type Block = {lines: T[][]; top: number; bottom: number; left: number; right: number; i: number};
    const box = (l: T[]) => ({top: Math.min(...l.map(b => b.r.top)), bottom: Math.max(...l.map(b => b.r.bottom)),
      left: Math.min(...l.map(b => b.r.left)), right: Math.max(...l.map(b => b.r.right))});
    const blocks: Block[] = [];
    for (const line of lines) {
      const r = box(line);
      const cur = blocks[blocks.length - 1];
      const h = r.bottom - r.top;
      if (cur && r.top >= cur.bottom - h * 0.5 && r.top - cur.bottom < h * 1.8 && Math.min(r.right, cur.right) - Math.max(r.left, cur.left) > 0) {
        cur.lines.push(line); cur.bottom = Math.max(cur.bottom, r.bottom); cur.left = Math.min(cur.left, r.left); cur.right = Math.max(cur.right, r.right);
      } else blocks.push({lines: [line], ...r, i: blocks.length});
    }
    if (blocks.length < 2) return lines;
    const all = lines.flat().map(b => (b as any).node?.data ?? '').join('');
    const rtl = (all.match(/\p{Script=Arabic}/gu) ?? []).length > (all.match(/\p{Script=Latin}/gu) ?? []).length;
    const before = (a: Block, b: Block) => {
      const xOver = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const yOver = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (xOver > 0 && a.bottom <= b.top + 2) return true;
      if (xOver <= 0 && yOver > 0.5 * Math.min(a.bottom - a.top, b.bottom - b.top)) return rtl ? a.left >= b.right : a.right <= b.left;
      return false;
    };
    const left = [...blocks];
    const out: Block[] = [];
    while (left.length) {
      const free = left.filter(b => !left.some(o => o !== b && before(o, b)));
      const next = (free.length ? free : left).reduce((m, b) => b.i < m.i ? b : m);
      out.push(next);
      left.splice(left.indexOf(next), 1);
    }
    return out.flatMap(b => b.lines);
  }

  /** The page ranges behind text[from, to): one per text node it touches (pieces may be out of page order) */
  private rangesFor(nodes: Piece[], from: number, to: number): Range[] {
    const out: Range[] = [];
    for (const n of nodes) {
      const a = Math.max(from, n.start), b = Math.min(to, n.start + n.node.length);
      if (b <= a) continue;
      const r = document.createRange();
      r.setStart(n.node, a - n.start);
      r.setEnd(n.node, b - n.start);
      out.push(r);
    }
    // EPUB: one range from first to last piece reads better on screen (covers spaces and inline marks between pieces)
    if (!this.pdfPage() && out.length > 1) {
      const r = document.createRange();
      r.setStart(out[0].startContainer, out[0].startOffset);
      r.setEnd(out[out.length - 1].endContainer, out[out.length - 1].endOffset);
      return [r];
    }
    return out;
  }

  /** Switch language and its voice; sentences are split again with that language's rules */
  private useLang(lang: NarrateLang) {
    if (lang === this.lang()) return;
    this.lang.set(lang);
    this.voice.set(this.load('narrate.voice.' + lang, DEFAULT_VOICE[lang]));
    this.dropAudio();
    this.chunks = this.collect(this.root());
  }

  private bookLangKey() { return 'narrate.lang.' + (this.bookTitle() || 'unknown').slice(0, 80); }

  /** Best guess from a little text: Sorani letters, or more Kurmanji than English small words */
  private guessLang(chunks: Chunk[]): NarrateLang {
    const text = chunks.map(c => c.text).join(' ');
    if ((text.match(SORANI_LETTERS) ?? []).length > 0) return 'ckb';
    if (text.split(/\s+/).some(w => SORANI_LEGACY.has(w))) return 'ckb';
    const words = text.toLowerCase().replace(/ı|\u0307/g, m => m === 'ı' ? 'i' : '').match(/[\p{L}']+/gu) ?? [];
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

  /**
   * English, Sorani (Arabic script with Sorani letters, or old-font Sorani) or Kurmanji (Latin script, Kurmanji small
   * words). null = something else (Persian, Arabic, Turkish, garbled font text...). 'unsure' = too little text to judge.
   */
  /** en / ckb / kmr from the book's language code; "ku" alone says Kurdish, the script on the page says which */
  private langFromBook(): NarrateLang | '' {
    const code = (this.bookLang() || '').toLowerCase().trim();
    if (/^en\b/.test(code)) return 'en';
    if (/^(ckb|ku-arab|ku-iq|ku-ir|sdh)\b/.test(code)) return 'ckb';
    if (/^(kmr|ku-latn|ku-tr|ku-sy)\b/.test(code)) return 'kmr';
    if (/^(ku|kur)\b/.test(code)) {
      const text = this.chunks.map(c => c.text).join(' ');
      return (text.match(/\p{Script=Arabic}/gu) ?? []).length > (text.match(/\p{Script=Latin}/gu) ?? []).length ? 'ckb' : 'kmr';
    }
    return '';
  }

  private detectLang(chunks: Chunk[]): NarrateLang | null | 'unsure' {
    const text = chunks.slice(0, 120).map(c => c.text).join(' ');
    const arabic = (text.match(/\p{Script=Arabic}/gu) ?? []).length;
    const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
    const letters = (text.match(/\p{L}/gu) ?? []).length;
    // Another alphabet (Cyrillic Kurdish, Greek...) or a broken font: nothing the voices can read
    if (letters >= 8 && (arabic + latin) / letters < 0.5) return null;
    if (looksGarbled(text)) return null;
    if (arabic + latin < 300) return 'unsure';
    if (arabic > latin) {
      const sorani = (text.match(SORANI_LETTERS) ?? []).length;
      if (sorani / arabic >= 0.02) return 'ckb';
      // Fonts with shifted glyphs come out full of stray marks (ٖ ٓ ٕ ْ ؿ): unreadable, so not Sorani either.
      if ((text.match(/[ْ-ٖؿ]/g) ?? []).length / arabic > 0.01) return null;
      const ws = text.split(/\s+/);
      return ws.filter(w => SORANI_LEGACY.has(w)).length / Math.max(ws.length, 1) >= 0.03 ? 'ckb' : null;
    }
    // Kurmanji set in Turkish fonts often has a dotless ı where i belongs, and a capital İ lowercases to i plus a dot mark
    const words = (text.toLowerCase().replace(/ı|\u0307/g, m => m === 'ı' ? 'i' : '').match(/[\p{L}']+/gu) ?? []).slice(0, 600);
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
      const r = c.ranges[0].getClientRects()[0] ?? c.ranges[0].getBoundingClientRect();
      return r.width + r.height > 0 && r.bottom > view.top && r.top < view.bottom && r.right > view.left && r.left < view.right;
    });
    return Math.max(0, i);
  }

  // ---- following along ----

  private viewRect() {
    const el = this.root();
    if (!el) return {top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth};
    const box = el.getBoundingClientRect();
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

  private highlight(ranges: Range[]) {
    const css = (window as any).CSS;
    if (!css?.highlights || typeof (window as any).Highlight === 'undefined') return;
    css.highlights.set(HIGHLIGHT, new (window as any).Highlight(...ranges));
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
