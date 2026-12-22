import { expect, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { Select } from './Select.js';

test('renders a labelled enhanced select without requiring a browser portal', () => {
  const region = { label: 'Europe', value: 'eu-west-1' };
  const markup = renderToStaticMarkup(<Select defaultValue={region} label="Region" name="region" options={[region]} />);

  expect(markup).toContain('for="region-input"');
  expect(markup).toContain('id="region-input"');
  expect(markup).toContain('Europe');
});

const optionsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ label: `Option ${index}`, value: index }));
const isTypable = (markup: string) => !/id="pick-input"[^>]*readonly|readonly[^>]*id="pick-input"/u.test(markup);

test('filters as you type only a list longer than eight options, unless told otherwise', () => {
  expect(isTypable(renderToStaticMarkup(<Select name="pick" options={optionsOf(8)} />))).toBe(false);
  expect(isTypable(renderToStaticMarkup(<Select name="pick" options={optionsOf(9)} />))).toBe(true);
  expect(isTypable(renderToStaticMarkup(<Select name="pick" options={optionsOf(2)} searchable />))).toBe(true);
  expect(isTypable(renderToStaticMarkup(<Select name="pick" options={optionsOf(20)} searchable={false} />))).toBe(
    false
  );
});

test('tells password managers the filter field is not a login field', () => {
  const markup = renderToStaticMarkup(<Select name="pick" options={optionsOf(20)} />);
  for (const attribute of [
    'data-1p-ignore="true"',
    'data-lpignore="true"',
    'data-bwignore="true"',
    'data-form-type="other"'
  ]) {
    expect(markup).toContain(attribute);
  }
});
