import { TestBed } from '@angular/core/testing';
import { HomePage } from './home-page';

describe('HomePage', () => {
  it('counts the clicks', async () => {
    const fixture = TestBed.createComponent(HomePage);
    await fixture.whenStable();
    const button: HTMLButtonElement = fixture.nativeElement.querySelector('button');
    button.click();
    await fixture.whenStable();
    expect(button.textContent).toBe('Clicked 1 times');
  });
});
