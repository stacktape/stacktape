import clsx from 'clsx';
import { Link } from './Link';

type Target = { url?: string; title?: string };

const NO_TARGET: Target = {};

function PagerLink({ target, direction }: { target: Target; direction: 'previous' | 'next' }) {
  if (!target.url) return null;
  return (
    <Link href={target.url} className={clsx('docs-pager__link', direction === 'next' && 'docs-pager__link--next')}>
      <span className="docs-pager__label">{direction === 'next' ? 'Next →' : '← Previous'}</span>
      <span className="docs-pager__title">{target.title}</span>
    </Link>
  );
}

/** The links to the previous and next page of a guide. A missing side leaves its half empty. */
export function PreviousNext({ left = NO_TARGET, right = NO_TARGET }: { left?: Target; right?: Target }) {
  return (
    <nav className="docs-pager" aria-label="Guide pages">
      <PagerLink target={left} direction="previous" />
      <PagerLink target={right} direction="next" />
    </nav>
  );
}
