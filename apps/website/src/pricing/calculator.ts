/**
 * The calculator on the pricing page: a monthly managed AWS spend, set with the number field, the slider or an
 * example, and its bill. The page arrives with the bill of the starting spend already written; this script shows the
 * controls and rewrites the bill as the spend changes. All amounts come from `fee.ts`.
 */
import { dollars } from './fee';
import { billWords, cellIndex, STOPS, stopIndex } from './scale';

const MAX_SPEND = 100_000_000;

const mount = (root: HTMLElement) => {
  const field = root.querySelector<HTMLInputElement>('[data-calc-field]');
  const range = root.querySelector<HTMLInputElement>('[data-calc-range]');
  const status = root.querySelector<HTMLElement>('[data-calc-status]');
  if (!field || !range) return;
  const outputs = [...root.querySelectorAll<HTMLElement>('[data-calc-out]')];
  const cells = [...root.querySelectorAll<HTMLElement>('[data-calc-cell]')];
  const freeRate = root.dataset.calcFree ?? '';

  const show = (spend: number, from?: HTMLInputElement) => {
    const words = billWords(spend, freeRate);
    for (const output of outputs) output.textContent = words[output.dataset.calcOut as keyof typeof words];
    const stop = stopIndex(spend);
    root.style.setProperty('--cl-at', String(stop));
    cells.forEach((cell, index) => cell.toggleAttribute('data-on', index === cellIndex(spend)));
    if (from !== range) range.value = String(stop);
    range.setAttribute('aria-valuetext', `${words.spend} a month`);
    if (from !== field) field.value = dollars(spend).slice(1);
    if (status)
      status.textContent = `${words.plan} plan at ${words.rate}: Stacktape fee ${words.fee}, total with AWS ${words.total}`;
  };

  const typed = () => Math.min(MAX_SPEND, Number.parseFloat(field.value.replace(/[^\d.]/g, '')) || 0);
  field.addEventListener('input', () => show(typed(), field));
  field.addEventListener('change', () => show(typed()));
  range.addEventListener('input', () => show(STOPS[Number(range.value)] ?? 0, range));
  for (const example of root.querySelectorAll<HTMLButtonElement>('[data-calc-example]')) {
    example.disabled = false;
    example.addEventListener('click', () => show(Number(example.dataset.calcExample)));
  }
  root.toggleAttribute('data-live', true);
};

for (const root of document.querySelectorAll<HTMLElement>('[data-calc]')) mount(root);
