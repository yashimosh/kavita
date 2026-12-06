import {ChangeDetectionStrategy, Component} from '@angular/core';
import {RouterLink} from '@angular/router';

/** read.: shown for an address that does not exist, instead of silently jumping to Home. */
@Component({
  selector: 'app-read-not-found',
  imports: [RouterLink],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="nf">
      <p class="code">404</p>
      <h1>This page does not exist</h1>
      <p class="sub">The link may be old or mistyped.</p>
      <a class="btn btn-primary" routerLink="/home">Go to Home</a>
    </section>
  `,
  styles: [`
    :host { display: block; }
    .nf { max-width: 32rem; margin: 0 auto; padding: 4rem 1.25rem; text-align: center; }
    .code { font-family: var(--read-mono); font-size: 0.8125rem; letter-spacing: .08em; color: var(--read-sub); margin: 0 0 0.75rem; }
    h1 { font-family: var(--read-display); font-weight: 400; font-size: 1.75rem; margin: 0 0 0.5rem; }
    .sub { color: var(--read-sub); margin: 0 0 1.5rem; }
  `],
})
export class ReadNotFoundComponent {}
