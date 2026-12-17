import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import { LuArrowLeft, LuArrowRight } from 'react-icons/lu';
import type { SidebarIcon } from '@/site-config';

export type PagerTarget = {
  url: string;
  title: string;
  /** Where the page is in the sidebar ("Databases"). */
  section?: string;
  /** What the page is about: the resource it documents, or its section's icon. */
  resourceType?: string;
  icon?: SidebarIcon | null;
};

function Sign({ resourceType, icon: Icon }: PagerTarget) {
  if (!resourceType && !Icon) return null;
  return (
    <span aria-hidden className="docs-pager__sign">
      {resourceType ? <ResourceIcon resourceType={resourceType} size={26} /> : Icon && <Icon size={20} />}
    </span>
  );
}

function PagerLink({ target, direction }: { target: PagerTarget; direction: 'previous' | 'next' }) {
  const isNext = direction === 'next';
  const Arrow = isNext ? LuArrowRight : LuArrowLeft;
  return (
    <a
      className={`docs-pager__link docs-pager__link--${direction}`}
      href={target.url.endsWith('/') ? target.url : `${target.url}/`}
      rel={isNext ? 'next' : 'prev'}
    >
      <Arrow aria-hidden className="docs-pager__arrow" size={18} />
      <Sign {...target} />
      <span className="docs-pager__text">
        <span className="docs-pager__label">
          {isNext ? 'Next' : 'Previous'}
          {target.section && <span className="docs-pager__section">{target.section}</span>}
        </span>
        <span className="docs-pager__title">{target.title}</span>
      </span>
    </a>
  );
}

/** The pages before and after this one, two pieces of one torn strip. A missing side leaves its half empty. */
export function PreviousNext({ left, right }: { left?: PagerTarget; right?: PagerTarget }) {
  if (!left && !right) return null;
  return (
    <nav className="docs-pager" aria-label="Previous and next page">
      {left && <PagerLink target={left} direction="previous" />}
      {right && <PagerLink target={right} direction="next" />}
    </nav>
  );
}
