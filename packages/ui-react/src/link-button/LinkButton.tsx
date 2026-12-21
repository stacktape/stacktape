import type { ComponentPropsWithRef } from 'react';

/**
 * `text` keeps the colour of running text; `muted` is a quieter action beside a heading or under a list, which turns to
 * the text colour under the pointer.
 */
export type LinkButtonTone = 'text' | 'muted';

export type LinkButtonProps = ComponentPropsWithRef<'button'> & {
  tone?: LinkButtonTone | undefined;
};

/**
 * A `<button>` that reads as a link inside a sentence ("Try again", "Resend", "and 3 more"): it acts on the page instead
 * of navigating, so it is not an `<a>`. It takes its font from the text around it, like a link, and draws the dotted
 * line of `Link`'s `text` tone, solid under the pointer.
 *
 * `className` is for placing it (a margin, a grid alignment), not for changing how it looks. Its focus ring is the
 * host's, which draws one for every focusable element.
 */
export function LinkButton({ tone = 'text', className, type = 'button', ...props }: LinkButtonProps) {
  return (
    <button
      // "button" by default: a link inside a form must not submit it.
      type={type}
      className={['stp-ui-link-button', tone === 'muted' && 'stp-ui-link-button--muted', className]
        .filter(Boolean)
        .join(' ')}
      {...props}
    />
  );
}
