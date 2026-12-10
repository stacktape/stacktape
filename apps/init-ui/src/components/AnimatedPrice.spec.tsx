import { describe, expect, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { AnimatedPrice } from './AnimatedPrice';

const textOf = (text: string) =>
  renderToStaticMarkup(<AnimatedPrice text={text} />)
    .replaceAll(/<[^>]+>/g, '|')
    .replaceAll(/\|+/g, ' ')
    .trim();

describe('AnimatedPrice', () => {
  it('says the amount and what it is for', () => {
    expect(textOf('$1,204 /month + usage')).toBe('$1,204 /month + usage');
  });

  it('keeps "From", which says that a part has no price', () => {
    expect(textOf('From $33 /month')).toBe('From $33 /month');
  });
});
