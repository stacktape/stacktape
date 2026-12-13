import { Tooltip, type TooltipPlacement, type TooltipProps } from '@stacktape/ui-react/tooltip';
import type { ReactNode } from 'react';
import { GoQuestion } from 'react-icons/go';

const FIXED_BARS = { name: 'flip', options: { padding: { top: 80, bottom: 80, left: 5, right: 5 } } };

/**
 * Where help opens. Among the page's content (`.w-help`), under the header and the bottom bar, and on the side of its
 * mark that has room between them, each 72 px at the most. The bar's own help opens over the page, clear of the bar.
 */
const IN_THE_PAGE: Pick<TooltipProps, 'appendTo' | 'popperOptions'> = {
  appendTo: () => document.querySelector('.w-help') ?? document.body,
  popperOptions: { modifiers: [FIXED_BARS] }
};
const IN_THE_BAR: Pick<TooltipProps, 'appendTo' | 'popperOptions'> = {
  popperOptions: { modifiers: [FIXED_BARS, { name: 'offset', options: { offset: [0, 32] } }] }
};

/**
 * The help mark: a `?` beside a control or a line, with the explanation in a tooltip, as the Console does it.
 *
 * Explanations live here rather than in paragraphs above a control. The mark takes keyboard focus and names what it
 * explains, because the explanation is nowhere else on the page. It opens below the mark, from its left edge, as the
 * Console's help does: above, it covers the heading or the number it explains.
 */
export function InfoTip({
  about,
  children,
  isInBar = false,
  placement = 'bottom-start',
  size = 14
}: {
  /** What it explains, for screen readers: "About secrets". */
  about: string;
  children: ReactNode;
  /** The mark is in the bottom bar. */
  isInBar?: boolean;
  placement?: TooltipPlacement;
  size?: number;
}) {
  return (
    <Tooltip content={children} maxWidth={340} placement={placement} {...(isInBar ? IN_THE_BAR : IN_THE_PAGE)}>
      <button aria-label={`About ${about}`} className="w-info" type="button">
        <GoQuestion aria-hidden size={size} />
      </button>
    </Tooltip>
  );
}
