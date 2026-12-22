import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { BiChevronUp } from 'react-icons/bi';
import type { WizardState } from '../session';
import { estimateOf, roughly } from '../steps/review-costs';
import { splitMonthly } from '../steps/review-model';
import { AnimatedPrice } from './AnimatedPrice';
import { InfoTip } from './InfoTip';

/**
 * The bar along the bottom of Review and Deploy: the monthly price on the left, the step's actions on the right, and
 * one short note beside them (what the action does, or what still blocks it).
 *
 * It spans the window and stays put while the page scrolls. Its height, whatever the viewport makes of it, is kept in
 * `--w-bar-space` on the root, and every page with a bar reserves that much at the end of its scroll area, so the last
 * row of a page can always be scrolled clear of it.
 */
export function ActionBar({
  price,
  note,
  className,
  align = 'window',
  children
}: {
  price?: ReactNode;
  note?: ReactNode;
  /** The step's own, for how its bar is laid out in a narrow window. */
  className?: string | undefined;
  /** `column`: the content lines up with the form column above it (Deploy), so price, note and button read as one. */
  align?: 'window' | 'column';
  /** Absent while the step has nothing to press yet. */
  children?: ReactNode;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (element === null) return;
    const root = document.documentElement;
    const measure = () =>
      root.style.setProperty('--w-bar-space', `${Math.ceil(element.getBoundingClientRect().height)}px`);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty('--w-bar-space');
    };
  }, []);
  return (
    <div
      className={['w-bar', align === 'column' ? 'is-column' : '', className ?? ''].filter(Boolean).join(' ')}
      ref={bar}
    >
      <div className="w-bar-inner">
        <div className="w-bar-price">{price}</div>
        <div className="w-bar-end">
          {note !== undefined && note !== null && note !== false && <div className="w-bar-note">{note}</div>}
          <div className="w-bar-actions">{children}</div>
        </div>
      </div>
    </div>
  );
}

/**
 * The price as the bar shows it: "$31 /month + usage", with what the estimate covers behind the help mark or, with
 * `details`, over the bar when the price is pressed. A new amount counts to its value, so a setting's effect on the
 * price is seen.
 *
 * `amount` is undefined while there is no estimate; `pending` then says whether one is still coming.
 */
export function BarPrice({
  amount,
  suffix,
  help,
  details,
  pending = false
}: {
  amount: string | undefined;
  suffix?: string | undefined;
  help?: ReactNode;
  details?: ReactNode;
  pending?: boolean;
}) {
  if (amount === undefined) {
    return (
      <span className="w-bar-amount">
        <small>{pending ? 'Estimating AWS cost…' : 'Estimate unavailable'}</small>
        {!pending && help !== undefined && (
          <InfoTip about="the cost estimate" isInBar size="small">
            {help}
          </InfoTip>
        )}
      </span>
    );
  }
  const figure = (
    <AnimatedPrice className="w-bar-figure" text={suffix === undefined ? amount : `${amount} ${suffix}`} />
  );
  if (details !== undefined) return <PriceOpener details={details}>{figure}</PriceOpener>;
  return (
    <span aria-live="polite" className="w-bar-amount">
      {figure}
      {help !== undefined && (
        <InfoTip about="the cost estimate" isInBar>
          {help}
        </InfoTip>
      )}
    </span>
  );
}

/** The price as a button: what it is made of opens over the bar, until it is pressed again, left or escaped. */
function PriceOpener({ details, children }: { details: ReactNode; children: ReactNode }) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Node && box.current?.contains(event.target) !== true) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener('pointerdown', onPress, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPress, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [isOpen]);
  return (
    <div className="w-bar-opener" ref={box}>
      <button
        aria-controls={id}
        aria-expanded={isOpen}
        className="w-bar-amount"
        onClick={() => setOpen(!isOpen)}
        ref={button}
        type="button"
      >
        {children}
        <BiChevronUp aria-hidden className="w-bar-chevron" size={18} />
      </button>
      <section aria-label="Estimated monthly cost" className="w-bar-details" hidden={!isOpen} id={id}>
        {details}
      </section>
    </div>
  );
}

const perMonth = (usage: boolean) => `/month${usage ? ' + usage' : ''}`;

/**
 * The bar's price for this session's file: the fixed monthly amount, and what the estimate covers. `suffix` words what
 * follows the amount ("/month on AWS + usage" on Review).
 */
export function MonthlyPrice({
  state,
  more,
  missing,
  details,
  isRough = false,
  suffix = perMonth
}: {
  state: WizardState;
  /** One more sentence behind the help mark. */
  more?: string;
  /** Behind the help mark when there is no estimate. */
  missing?: string;
  /** What the price opens to; the help mark's text otherwise. */
  details?: ReactNode;
  /** Review's: "About $32". */
  isRough?: boolean;
  suffix?: (usage: boolean) => string;
}) {
  const price = state.composition?.price;
  if (price === undefined) {
    return <BarPrice amount={undefined} help={missing} pending={state.composition?.priceUnavailable !== true} />;
  }
  // The same statement as Review's cost card: the rows added up, the stored secrets among them, and "From" when a
  // resource in the file has no price.
  const estimate = estimateOf(state);
  if (estimate === undefined) {
    const { amount, usage } = splitMonthly(price.monthly);
    return (
      <BarPrice
        amount={amount === undefined ? price.monthly : isRough ? roughly(amount) : amount}
        suffix={amount === undefined ? undefined : suffix(usage)}
      />
    );
  }
  return (
    <BarPrice
      amount={isRough ? roughly(estimate.totalText) : estimate.totalText}
      details={details}
      help={
        <>
          This estimate uses AWS list prices in {estimate.region} for what runs all month
          {estimate.secrets === undefined
            ? ''
            : `, including ${estimate.secrets.count} ${estimate.secrets.count === 1 ? 'secret' : 'secrets'}`}
          .{estimate.usage ? ' AWS bills requests, data sent to visitors, and other usage on top.' : ''}
          {estimate.unpriced.length > 0
            ? ` This total doesn't include ${estimate.unpriced.join(', ')} because no estimate is available.`
            : ''}
          {more === undefined ? '' : ` ${more}`}
        </>
      }
      suffix={suffix(estimate.usage)}
    />
  );
}
