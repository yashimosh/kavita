import {ReadNowService} from '../../../_services/read-now.service';
import {SeriesService} from '../../../_services/series.service';
import {Series} from '../../../_models/series';
import {ReadSchemeService} from '../../../_services/read-scheme.service';
import {ChangeDetectionStrategy, ChangeDetectorRef, Component, computed, DestroyRef, effect, inject, signal} from '@angular/core';
import {DOCUMENT} from '@angular/common';
import {toSignal} from '@angular/core/rxjs-interop';
import {NavigationEnd, Router, RouterLink, RouterLinkActive} from '@angular/router';
import {filter, map, switchMap, tap} from 'rxjs/operators';
import {ImageService} from 'src/app/_services/image.service';
import {Library, LibraryType} from '../../../_models/library/library';
import {AccountService} from '../../../_services/account.service';
import {NavService} from '../../../_services/nav.service';
import {EVENTS, MessageHubService} from '../../../_services/message-hub.service';
import {takeUntilDestroyed} from "@angular/core/rxjs-interop";
import {BehaviorSubject, merge, Observable, of, ReplaySubject, startWith} from "rxjs";
import {AsyncPipe} from "@angular/common";
import {SideNavItemComponent} from "../side-nav-item/side-nav-item.component";
import {TranslocoDirective} from "@jsverse/transloco";
import {SideNavStreamType} from "../../../_models/sidenav/sidenav-stream-type.enum";
import {LicenseService} from "../../../_services/license.service";
import {BreakpointService} from "../../../_services/breakpoint.service";
import {ShelfService} from '../../../_services/shelf.service';
import {Shelf} from '../../../_models/shelf';
import {FormsModule} from '@angular/forms';
import {ToastrService} from 'ngx-toastr';

@Component({
  selector: 'app-side-nav',
  imports: [TranslocoDirective, FormsModule, RouterLink, RouterLinkActive],
  templateUrl: './side-nav.component.html',
  styleUrls: ['./side-nav.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class SideNavComponent {
  private readonly router = inject(Router);
  private readonly messageHub = inject(MessageHubService);
  protected readonly navService = inject(NavService);
  protected readonly imageService = inject(ImageService);
  private readonly seriesService = inject(SeriesService);
  private readonly document = inject(DOCUMENT);
  protected readonly scheme = inject(ReadSchemeService);
  protected readonly Math = Math;
  protected readonly accountService = inject(AccountService);
  protected readonly licenseService = inject(LicenseService);
  private readonly destroyRef = inject(DestroyRef);
  protected readonly breakpointService = inject(BreakpointService);
  private readonly shelfService = inject(ShelfService);
  private readonly toastr = inject(ToastrService);
  private readonly cdRef = inject(ChangeDetectorRef);

  showNewShelfModal = false;
  newShelfTitle = '';

  private shelvesRefresh$ = new BehaviorSubject<void>(undefined);

  shelves$: Observable<Shelf[]> = this.shelvesRefresh$.pipe(
    switchMap(() => this.shelfService.getShelves()),
    takeUntilDestroyed(this.destroyRef),
  );

  readonly shelves = toSignal(this.shelves$, {initialValue: [] as Shelf[]});

  /** Up to three books you are in the middle of */
  readonly reading = signal<Series[]>([]);

  readonly readNow = inject(ReadNowService);
  /** In-progress books other than the one in the Now card */
  readonly alsoReading = computed(() => this.reading().filter(s => s.id !== this.readNow.current()?.series.id).slice(0, 2));

  readonly shelfFilter = signal('');
  readonly visibleShelves = computed(() => {
    const q = this.shelfFilter().trim().toLowerCase();
    const list = [...this.shelves()].sort((a, b) => a.title.localeCompare(b.title));
    return q ? list.filter(s => s.title.toLowerCase().includes(q)) : list;
  });

  // Drag a book (cover or title) from anywhere onto a shelf
  readonly dragging = signal(false);
  readonly dropTarget = signal(0);
  readonly justAdded = signal(0);
  private dragDepth = 0;

  collapseSideNavOnMobileNav$ = this.router.events.pipe(
    filter(event => event instanceof NavigationEnd),
    takeUntilDestroyed(this.destroyRef),
    map(evt => evt as NavigationEnd),
    filter(() => this.breakpointService.isMobile() && this.navService.sideNavCollapsedSignal()),
    filter(collapsed => !collapsed)
  );

  constructor() {
    if (this.breakpointService.isMobile()) {
      this.navService.collapseSideNav(true);
    }
    this.loadReading();
    if (!this.readNow.loaded()) this.readNow.refresh();
    let lastUrl = this.router.url;
    this.router.events.pipe(filter(e => e instanceof NavigationEnd), takeUntilDestroyed(this.destroyRef))
      .subscribe(e => {
        const url = (e as NavigationEnd).urlAfterRedirects;
        // Coming back from a reader: position and progress have changed
        if (/\/(book|manga|pdf)\b/.test(lastUrl) && !/\/(book|manga|pdf)\b/.test(url)) {
          this.readNow.refresh();
          this.loadReading();
        }
        lastUrl = url;
      });
    this.collapseSideNavOnMobileNav$.subscribe(() => {
      this.navService.collapseSideNav(false);
    });
  }

  private loadReading() {
    this.seriesService.getOnDeck(1, 4).subscribe({
      next: res => this.reading.set((res.result || []).slice(0, 4)),
      error: () => this.reading.set([]),
    });
  }

  /** Book id from whatever was dragged: a series link or a cover image URL */
  private seriesIdFrom(e: DragEvent): number | null {
    const dt = e.dataTransfer;
    if (!dt) return null;
    const text = [dt.getData('text/uri-list'), dt.getData('text/plain'), dt.getData('text/html')].join(' ');
    const m = text.match(/series-cover\?seriesId=(\d+)/) || text.match(/\/series\/(\d+)/);
    return m ? Number(m[1]) : null;
  }

  private looksLikeBook(e: DragEvent) {
    const types = Array.from(e.dataTransfer?.types || []);
    return types.includes('text/uri-list') || types.includes('text/plain');
  }

  onDragEnter(e: DragEvent) {
    if (!this.looksLikeBook(e)) return;
    this.dragDepth++;
    this.dragging.set(true);
  }

  onDragLeave(_: DragEvent) {
    this.dragDepth = Math.max(0, this.dragDepth - 1);
    if (this.dragDepth === 0) { this.dragging.set(false); this.dropTarget.set(0); }
  }

  onDragOver(e: DragEvent, shelf: Shelf) {
    if (!this.looksLikeBook(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    this.dropTarget.set(shelf.id);
  }

  onDrop(e: DragEvent, shelf: Shelf) {
    e.preventDefault();
    e.stopPropagation();
    this.dragDepth = 0;
    this.dragging.set(false);
    this.dropTarget.set(0);
    const seriesId = this.seriesIdFrom(e);
    if (!seriesId) {
      this.toastr.info('Drag a book cover or title onto a shelf.');
      return;
    }
    this.shelfService.addSeriesToShelf(shelf.id, [seriesId]).subscribe({
      next: () => {
        this.toastr.success(`Added to ${shelf.title}`);
        this.justAdded.set(shelf.id);
        setTimeout(() => this.justAdded.set(0), 1300);
        this.shelvesRefresh$.next();
      },
      error: () => this.toastr.error('Could not add the book to the shelf.'),
    });
  }

  /** The upload input lives in the top bar */
  uploadBook() {
    this.document.getElementById('nav-upload-input')?.click();
  }

  toggleNavBar() {
    this.navService.toggleSideNav();
  }

  openNewShelf() {
    this.showNewShelfModal = true;
    this.cdRef.markForCheck();
  }

  closeNewShelf() {
    this.showNewShelfModal = false;
    this.newShelfTitle = '';
    this.cdRef.markForCheck();
  }

  createShelf() {
    const title = this.newShelfTitle.trim();
    if (!title) return;
    this.shelfService.createShelf(title).subscribe({
      next: () => {
        this.closeNewShelf();
        this.shelvesRefresh$.next();
      },
      error: () => this.toastr.error('Could not create shelf')
    });
  }

  getLibraryTypeIcon(format: LibraryType) {
    switch (format) {
      case LibraryType.Book:
      case LibraryType.LightNovel:
        return 'fa-book';
      case LibraryType.Comic:
      case LibraryType.ComicVine:
      case LibraryType.Manga:
        return 'fa-book-open';
      case LibraryType.Images:
        return 'fa-images';
    }
  }

  getLibraryImage(library: Library) {
    if (library.coverImage) return this.imageService.getLibraryCoverImage(library.id);
    return null;
  }

  protected readonly SideNavStreamType = SideNavStreamType;
}
