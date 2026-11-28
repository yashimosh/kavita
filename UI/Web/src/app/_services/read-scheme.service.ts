import {DOCUMENT} from '@angular/common';
import {computed, inject, Injectable, signal} from '@angular/core';

export type ReadScheme = 'system' | 'light' | 'dark';
const KEY = 'read.scheme';

/**
 * Light / dark / follow the device. Remembered per browser. The same logic runs once in index.html
 * before Angular starts, so the page never flashes the wrong colours.
 */
@Injectable({providedIn: 'root'})
export class ReadSchemeService {
  private readonly document = inject(DOCUMENT);
  private readonly media = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

  readonly choice = signal<ReadScheme>(this.load());
  private readonly systemLight = signal(!!this.media?.matches);
  readonly isLight = computed(() => this.choice() === 'light' || (this.choice() === 'system' && this.systemLight()));

  constructor() {
    this.media?.addEventListener?.('change', e => {
      this.systemLight.set(e.matches);
      this.apply();
    });
    this.apply();
  }

  set(choice: ReadScheme) {
    this.choice.set(choice);
    try { localStorage.setItem(KEY, choice); } catch { /* storage blocked */ }
    this.apply();
  }

  /** Light → dark → system → light */
  cycle() {
    const order: ReadScheme[] = ['system', 'light', 'dark'];
    this.set(order[(order.indexOf(this.choice()) + 1) % order.length]);
  }

  private apply() {
    const light = this.isLight();
    const html = this.document.documentElement;
    html.classList.toggle('read-light', light);
    this.document.body?.setAttribute('theme', light ? 'light' : 'dark');
    const color = light ? '#EDEDEB' : '#0A0A0A';
    this.document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
    this.document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', light ? 'light' : 'dark');
    this.document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]')?.setAttribute('content', light ? 'default' : 'black');
  }

  private load(): ReadScheme {
    try {
      const v = localStorage.getItem(KEY);
      return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
    } catch { return 'system'; }
  }
}
