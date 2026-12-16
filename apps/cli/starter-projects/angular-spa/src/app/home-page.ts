import { Component, signal } from '@angular/core';

@Component({
  template: `
    <main>
      <h1>Angular on AWS</h1>
      <p>Edit <code>src/app/home-page.ts</code> and deploy to see the change.</p>
      <button (click)="increase()">Clicked {{ count() }} times</button>
    </main>
  `,
})
export class HomePage {
  protected readonly count = signal(0);

  protected increase() {
    this.count.update((count) => count + 1);
  }
}
