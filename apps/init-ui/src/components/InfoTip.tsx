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

/** In a dialog: the tooltip's own defaults, inside the dialog's layer, as narrow as the dialog's column. */
const IN_A_DIALOG: Pick<TooltipProps, 'maxWidth'> = { maxWidth: 320 };

/** The glyph's size in each of the two sizes: see `InfoTip`. */
const GLYPH = { normal: 16, small: 14 } as const;

/**
 * The help mark: a `?` beside a control or a line, with the explanation in a tooltip, as the Console does it.
 *
 * Explanations live here rather than in paragraphs above a control. The mark takes keyboard focus and names what it
 * explains, because the explanation is nowhere else on the page. It opens below the mark, from its left edge, as the
 * Console's help does: above, it covers the heading or the number it explains.
 *
 * One size everywhere, with one exception:
 * - `normal`, a 16 px mark, beside text of 14 px and more: names of settings and resources, titles, figures.
 * - `small`, a 14 px mark, only beside text of 13 px and less: labels in small type, small caps, footnotes, the bar's
 *   small print.
 * Both are a 24 px square to hit. The square reaches past the glyph without taking room (`.w-info`), so the mark takes
 * the room of its glyph, and its centre is on the middle of the line of text beside it. The space before it is the
 * container's: 6 px wherever it follows text.
 *
 * In a dialog (`isInDialog`) the help opens by the tooltip's defaults, at most 320 px wide, and the mark is the small
 * glyph in the normal square.
 */
export function InfoTip({
  about,
  children,
  isInBar = false,
  isInDialog = false,
  placement = 'bottom-start',
  size = 'normal'
}: {
  /** What it explains, for screen readers: "About secrets". */
  about: string;
  children: ReactNode;
  /** The mark is in the bottom bar. */
  isInBar?: boolean;
  /** The mark is in a dialog. */
  isInDialog?: boolean;
  placement?: TooltipPlacement;
  /** `small` only beside text of 13 px and less. */
  size?: keyof typeof GLYPH;
}) {
  const opens = isInDialog ? IN_A_DIALOG : isInBar ? IN_THE_BAR : IN_THE_PAGE;
  return (
    <Tooltip content={children} maxWidth={340} placement={placement} {...opens}>
      <button aria-label={`About ${about}`} className={`w-info is-${size}`} type="button">
        <GoQuestion aria-hidden size={isInDialog ? GLYPH.small : GLYPH[size]} />
      </button>
    </Tooltip>
  );
}
