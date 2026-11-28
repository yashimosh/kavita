import {ChangeDetectionStrategy, Component, computed, inject, OnInit, signal} from '@angular/core';
import {Router, RouterLink} from '@angular/router';
import {FormsModule} from '@angular/forms';
import {catchError, forkJoin, of} from 'rxjs';
import {Shelf} from '../../../_models/shelf';
import {Series} from '../../../_models/series';
import {ShelfService} from '../../../_services/shelf.service';
import {ImageService} from '../../../_services/image.service';

interface ShelfRow {
  shelf: Shelf;
  books: Series[];
  reading: number;
}

/**
 * All shelves as rows you can tap: name, how many books, the first covers, how many you are reading.
 */
@Component({
  selector: 'app-all-shelves',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './all-shelves.component.html',
  styleUrls: ['./all-shelves.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush
})
export class AllShelvesComponent implements OnInit {
  private readonly shelfService = inject(ShelfService);
  private readonly router = inject(Router);
  public readonly imageService = inject(ImageService);

  readonly rows = signal<ShelfRow[]>([]);
  readonly isLoading = signal(true);
  readonly filter = signal('');
  readonly creating = signal(false);
  newShelfTitle = '';

  readonly visibleRows = computed(() => {
    const q = this.filter().trim().toLowerCase();
    return q ? this.rows().filter(r => r.shelf.title.toLowerCase().includes(q)) : this.rows();
  });
  readonly totalBooks = computed(() => this.rows().reduce((a, r) => a + r.shelf.itemCount, 0));

  // Upload (drop a file anywhere on the page, or the button at the bottom)
  dragOver = false;
  uploadFile: File | null = null;
  uploadTitle = '';
  showUploadModal = false;
  readonly isUploading = signal(false);
  readonly uploadMessage = signal('');

  ngOnInit() {
    this.loadShelves();
  }

  loadShelves() {
    this.isLoading.set(true);
    this.shelfService.getShelves().subscribe({
      next: shelves => this.loadPreviews(shelves),
      error: () => this.isLoading.set(false),
    });
  }

  private loadPreviews(shelves: Shelf[]) {
    const sorted = [...shelves].sort((a, b) => a.title.localeCompare(b.title));
    if (sorted.length === 0) {
      this.rows.set([]);
      this.isLoading.set(false);
      return;
    }
    this.rows.set(sorted.map(shelf => ({shelf, books: [], reading: 0})));
    this.isLoading.set(false);
    forkJoin(sorted.map(s => this.shelfService.getSeriesInShelf(s.id).pipe(catchError(() => of([] as Series[])))))
      .subscribe(lists => {
        this.rows.set(sorted.map((shelf, i) => ({
          shelf,
          books: lists[i],
          reading: lists[i].filter(b => b.pagesRead > 0 && b.pagesRead < b.pages).length,
        })));
      });
  }

  createShelf() {
    const title = this.newShelfTitle.trim();
    if (!title) return;
    this.shelfService.createShelf(title).subscribe(shelves => {
      this.newShelfTitle = '';
      this.creating.set(false);
      const created = shelves.find(s => s.title === title);
      if (created) {
        this.router.navigate(['/shelves', created.id], {queryParams: {add: 1}});
      } else {
        this.loadPreviews(shelves);
      }
    });
  }

  cancelCreate() {
    this.newShelfTitle = '';
    this.creating.set(false);
  }

  onDragOver(event: DragEvent) {
    event.preventDefault();
    this.dragOver = true;
  }

  onDragLeave() {
    this.dragOver = false;
  }

  onDrop(event: DragEvent) {
    event.preventDefault();
    this.dragOver = false;
    const file = event.dataTransfer?.files?.[0];
    if (file) this.prepareUpload(file);
  }

  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) this.prepareUpload(file);
  }

  prepareUpload(file: File) {
    this.uploadFile = file;
    this.uploadTitle = file.name.replace(/\.(epub|pdf|cbz|cbr)$/i, '');
    this.showUploadModal = true;
  }

  confirmUpload() {
    if (!this.uploadFile) return;
    this.isUploading.set(true);
    this.uploadMessage.set('');
    this.shelfService.uploadBook(this.uploadFile, this.uploadTitle).subscribe({
      next: res => {
        this.uploadMessage.set(res.message);
        this.isUploading.set(false);
        this.uploadFile = null;
        this.uploadTitle = '';
        setTimeout(() => {
          this.showUploadModal = false;
          this.uploadMessage.set('');
        }, 2000);
      },
      error: () => {
        this.uploadMessage.set('Upload failed. Check the file and try again.');
        this.isUploading.set(false);
      }
    });
  }

  cancelUpload() {
    this.showUploadModal = false;
    this.uploadFile = null;
    this.uploadTitle = '';
    this.uploadMessage.set('');
  }
}
