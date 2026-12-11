import { RadioGroup } from '@stacktape/ui-react/radio-group';
import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import type { ResourceSetting } from '@stacktape/config-inference/compose/resource-settings';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { BiChevronRight, BiErrorCircle, BiFile, BiKey, BiLinkExternal, BiNetworkChart } from 'react-icons/bi';
import { AnimatedPrice } from '../components/AnimatedPrice';
import { Expand } from '../components/Expand';
import { InfoTip } from '../components/InfoTip';
import type { WizardState } from '../session';
import { money, requestCount, SECRET_MONTHLY, trafficExamples, type Estimate } from './review-costs';
import { isKnownResourceType, PUBLIC_DATABASE_ABOUT, resourceFacts } from './review-model';
import { PriceHelp, ResourcePrice, ResourceTile } from './ReviewSettings';

type Price = NonNullable<NonNullable<WizardState['composition']>['price']>;

/*
 * The lines of the bill. Every line has the same four columns: the disclosure arrow, the icon, what it is, what it
 * costs. A line without one of them leaves its column empty, so names start and prices end at one edge down the list.
 */

/** How long a line takes to open (`Expand`), with a frame to spare. */
export const OPENING_MS = 280;

export type ResourceEntry = {
  name: string;
  resource: { type: string; properties: Record<string, unknown> };
  title: string;
  settings: ResourceSetting[];
};

/** Something the app needs that the deploy does not create: its name, the settings it is read from, what to do. */
export type ExternalEntry = { name: string; label: string; variables: string[]; about: string | undefined };

/** A choice for this app: each option is a line of its own, with what it changes the price by in the price column. */
export type Choice = {
  id: string;
  label: string;
  about: string;
  /** The analysis marked it as worth checking before deploying. */
  isFlagged: boolean;
  options: Array<{
    value: string;
    label: string;
    help?: string | undefined;
    /** "+$9/mo" */
    price?: string | undefined;
    isDisabled?: boolean | undefined;
  }>;
  value: string;
  isDisabled: boolean;
  /** What the current value means, in a line under the options. */
  note?: string | undefined;
  onChange: (value: string) => void;
  /** Its control was used, whatever was picked. */
  onUse?: (() => void) | undefined;
};

/** A resource: what it is, what the money buys, its price. It opens in place to its settings (`children`). */
export function ResourceLine({
  entry,
  price,
  hasNoPrice,
  isOpen,
  isPointedAt,
  isStatic,
  onToggle,
  onPointAt,
  lineRef,
  children
}: {
  entry: ResourceEntry;
  price: Price | undefined;
  hasNoPrice: boolean;
  isOpen: boolean;
  /** The pointer is on its node in the picture. */
  isPointedAt: boolean;
  /** The analysis is not over: the line says what it found, and has nothing to open yet. */
  isStatic: boolean;
  onToggle: () => void;
  /** The pointer came on the line, or left it: its node in the picture lights up. */
  onPointAt: (isPointing: boolean) => void;
  /** Hands the line's button to the list, which keeps it in view while the line opens. */
  lineRef: (name: string, element: HTMLButtonElement | null) => void;
  children: ReactNode;
}) {
  const id = useId();
  const isKnown = isKnownResourceType(entry.resource.type);
  const facts = resourceFacts(entry.resource, entry.settings);
  const isPublic = facts.endsWith(' · public');
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape from any control of the line closes it.
    <li
      className="rv-item"
      data-open={isOpen ? 'true' : undefined}
      onKeyDown={(event) => {
        if (!isOpen || event.key !== 'Escape' || event.defaultPrevented) return;
        // A menu, a tooltip or a field takes its own Escape first.
        if (event.target instanceof Element && event.target.closest('.rv-resource [aria-expanded="true"]')) return;
        if (document.querySelector('.stp-ui-tooltip, [role="listbox"]') !== null) return;
        event.stopPropagation();
        onToggle();
        event.currentTarget.querySelector<HTMLElement>('.rv-row-toggle')?.focus({ preventScroll: true });
      }}
    >
      <div
        className="rv-row"
        data-hovered={isPointedAt ? 'true' : undefined}
        data-unknown={isKnown ? undefined : 'true'}
        onPointerEnter={(event) => {
          if (event.pointerType === 'mouse' && !isStatic) onPointAt(true);
        }}
        onPointerLeave={() => onPointAt(false)}
      >
        <button
          aria-controls={`${id}-settings`}
          aria-describedby={`${id}-price`}
          aria-expanded={isOpen}
          className="rv-row-toggle"
          disabled={isStatic}
          onClick={onToggle}
          ref={(element) => lineRef(entry.name, element)}
          type="button"
        >
          <BiChevronRight aria-hidden className="rv-row-chevron" size={20} />
          <ResourceTile type={entry.resource.type} />
          <span className="rv-row-name">
            <strong>{isKnown ? entry.title : entry.name}</strong>
            <small>
              {isPublic ? (
                <>
                  {facts.slice(0, -'public'.length)}
                  <Tooltip content={PUBLIC_DATABASE_ABOUT} maxWidth={300} placement="bottom">
                    <span className="rv-row-public">public</span>
                  </Tooltip>
                </>
              ) : (
                facts
              )}
            </small>
          </span>
        </button>
        <span className="rv-row-price" id={`${id}-price`}>
          {isOpen && isKnown && (
            <PriceHelp name={entry.name} price={price} settings={entry.settings} type={entry.resource.type} />
          )}
          {isKnown ? (
            <ResourcePrice hasNoPrice={hasNoPrice} name={entry.name} price={price} />
          ) : (
            <span className="rv-price rv-price--muted">Unknown</span>
          )}
        </span>
      </div>
      <Expand className="rv-item-body" id={`${id}-settings`} isOpen={isOpen}>
        {children}
      </Expand>
    </li>
  );
}

/** A line with nothing to open: what the total also holds, and what the app needs that this deploy does not create. */
function PlainLine({
  icon,
  name,
  about,
  detail,
  price
}: {
  icon?: ReactNode;
  name: string;
  about?: ReactNode;
  detail?: ReactNode;
  price?: ReactNode;
}) {
  return (
    <li className="rv-item">
      <div className="rv-row rv-row--plain">
        <span />
        <span aria-hidden className="rv-tile" data-empty={icon === undefined ? 'true' : undefined}>
          {icon}
        </span>
        <span className="rv-row-name">
          <strong>
            {name}
            {about !== undefined && <InfoTip about={name.toLowerCase()}>{about}</InfoTip>}
          </strong>
          {detail !== undefined && <small>{detail}</small>}
        </span>
        <span className="rv-row-price">{price}</span>
      </div>
    </li>
  );
}

/** After the resources: the stored secrets, what the stack shares, and what is not created. */
export function OtherLines({
  estimate,
  external,
  untouched
}: {
  estimate: Estimate | undefined;
  external: readonly ExternalEntry[];
  /** The deployment tools whose setup stays as it is: "Vercel and Terraform". */
  untouched: string | undefined;
}) {
  return (
    <>
      {estimate?.secrets !== undefined && (
        <PlainLine
          about={
            <>
              Each <code>$Secret</code> is stored in AWS Secrets Manager in your AWS account ($
              {SECRET_MONTHLY.toFixed(2)}
              /month each), including generated passwords. The Deploy step asks only for values you need to supply.
            </>
          }
          detail="AWS Secrets Manager"
          icon={<BiKey size={18} />}
          name={`${estimate.secrets.count} ${estimate.secrets.count === 1 ? 'secret' : 'secrets'}`}
          price={
            <span className="rv-price">
              <AnimatedPrice text={estimate.secrets.text.replace('/mo', ' /mo')} />
            </span>
          }
        />
      )}
      {(estimate?.shared ?? []).map((part) => (
        <PlainLine
          about={part.about}
          detail={part.detail}
          icon={<BiNetworkChart size={18} />}
          key={part.key}
          name={part.label}
          price={
            <span className="rv-price">
              <AnimatedPrice text={part.text.replace('/mo', ' /mo')} />
            </span>
          }
        />
      ))}
      {external.map((entry) => (
        <PlainLine
          about={entry.about}
          detail={
            <>
              Not created by Stacktape
              {entry.variables.map((variable) => (
                <code key={variable}> · {variable}</code>
              ))}
            </>
          }
          icon={<BiLinkExternal size={18} />}
          key={entry.name}
          name={entry.label}
        />
      ))}
      {untouched !== undefined && (
        <PlainLine
          about={`Stacktape deploys a separate copy on AWS. It won't change anything managed by ${untouched}.`}
          detail="Untouched"
          icon={<BiFile size={18} />}
          name={`Config for ${untouched}`}
        />
      )}
    </>
  );
}

/** More options than this are picked from a menu. */
const MOST_OPTION_LINES = 4;

/** A choice for this app: its name on a line, then a line per option. */
function ChoiceLines({ choice }: { choice: Choice }) {
  const id = useId();
  const selectOptions: Array<SelectOption<string>> = choice.options.map((option) => ({
    value: option.value,
    label: option.label
  }));
  return (
    <div className="rv-choice" data-flagged={choice.isFlagged ? 'true' : undefined}>
      <p className="rv-choice-name">
        {choice.label}
        {choice.about !== '' && <InfoTip about={choice.label.toLowerCase()}>{choice.about}</InfoTip>}
        {choice.isFlagged && <span className="rv-flag">Check</span>}
      </p>
      <div
        className="rv-choice-control"
        onClickCapture={choice.onUse}
        onKeyDownCapture={
          choice.onUse === undefined
            ? undefined
            : (event) => {
                if (event.key !== 'Tab' && event.key !== 'Shift' && event.key !== 'Escape') choice.onUse?.();
              }
        }
        role="presentation"
      >
        {choice.options.length > MOST_OPTION_LINES ? (
          <Select
            disabled={choice.isDisabled}
            hideLabel
            label={choice.label}
            name={`choice-${id}`}
            onChange={(picked) => {
              if (picked !== null && !Array.isArray(picked)) choice.onChange((picked as SelectOption<string>).value);
            }}
            options={selectOptions}
            reserveMessageSpace={false}
            value={selectOptions.find((option) => option.value === choice.value) ?? null}
            width="100%"
          />
        ) : (
          <RadioGroup
            className="rv-options"
            disabled={choice.isDisabled}
            label={<span className="sr-only">{choice.label}</span>}
            name={`choice-${id}`}
            onValueChange={choice.onChange}
            options={choice.options.map((option) => ({
              value: option.value,
              ...(option.isDisabled === true ? { disabled: true } : {}),
              label: (
                <span className="rv-option-line">
                  {option.help === undefined ? (
                    <span>{option.label}</span>
                  ) : (
                    <Tooltip content={option.help} maxWidth={280} placement="top-start">
                      <span>{option.label}</span>
                    </Tooltip>
                  )}
                  {option.price !== undefined && <span className="rv-option-price">{option.price}</span>}
                </span>
              )
            }))}
            value={choice.value}
          />
        )}
      </div>
      {choice.note !== undefined && <p className="rv-choice-note">{choice.note}</p>}
    </div>
  );
}

/** The choices for this app, after what is created. Those to check are counted, at the list's edge while out of view. */
export function ChoicesSection({
  choices,
  toCheck,
  onCheck
}: {
  choices: readonly Choice[];
  toCheck: number;
  /** Brings the first choice to check into view. */
  onCheck: () => void;
}) {
  if (choices.length === 0) return null;
  return (
    <section aria-label="Choices for this app" className="rv-choices">
      <header className="rv-choices-head" data-check={toCheck > 0 ? 'true' : undefined}>
        <h3 className="rv-group-title">
          Choices for this app
          <span className="rv-group-count">{choices.length}</span>
        </h3>
        {toCheck > 0 && (
          <button className="rv-attention" onClick={onCheck} type="button">
            <BiErrorCircle aria-hidden size={15} />
            {toCheck} {toCheck === 1 ? 'choice' : 'choices'} to check
          </button>
        )}
      </header>
      {choices.map((choice) => (
        <ChoiceLines choice={choice} key={choice.id} />
      ))}
    </section>
  );
}

/**
 * The last line of the bill: what the lines above add up to, and what that leaves out. It opens to what traffic would
 * add, the "+ usage" in numbers.
 */
export function TotalLine({
  entries,
  estimate,
  price,
  hasNoPrice,
  isSleeping,
  notIncluded
}: {
  entries: readonly ResourceEntry[];
  estimate: Estimate | undefined;
  price: Price | undefined;
  hasNoPrice: boolean;
  /** The stage sleeps when unused, so the total is what it costs awake. */
  isSleeping: boolean;
  /** What the app needs that is bought elsewhere: "RabbitMQ and NATS". */
  notIncluded: string | undefined;
}) {
  const id = useId();
  const [isOpen, setOpen] = useState(false);
  // It is the last line, so what it opens to is under the list's edge: the list follows while it opens.
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isOpen) return;
    const started = performance.now();
    let frame = requestAnimationFrame(function follow() {
      box.current?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
      if (performance.now() - started < OPENING_MS) frame = requestAnimationFrame(follow);
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);
  const unpriced = estimate?.unpriced ?? [];
  const examples = trafficExamples(
    price,
    entries.map((entry) => {
      const memory = entry.settings.find((setting) => setting.id === 'memory')?.value;
      return { name: entry.name, ...(typeof memory === 'number' ? { memoryMb: memory } : {}) };
    }),
    { fixed: estimate?.total }
  );
  const name = (
    <span className="rv-row-name">
      <strong>Estimated monthly cost</strong>
      {estimate !== undefined && (
        <small>
          {unpriced.length > 0 && (
            <span className="rv-total-warn">
              Excludes{' '}
              {unpriced.map((resource) => (
                <code key={resource}>{resource}</code>
              ))}{' '}
              (no estimate).{' '}
            </span>
          )}
          AWS list prices in {estimate.region}
          {notIncluded !== undefined && <> · {notIncluded} not included</>}
        </small>
      )}
    </span>
  );
  return (
    <section aria-label="Estimated monthly cost" className="rv-total" data-open={isOpen ? 'true' : undefined} ref={box}>
      <div className={`rv-row${examples === undefined ? ' rv-row--plain' : ''} rv-row--total`}>
        {examples === undefined ? (
          <>
            <span />
            <span />
            {name}
          </>
        ) : (
          <button
            aria-controls={id}
            aria-expanded={isOpen}
            className="rv-row-toggle"
            onClick={() => setOpen(!isOpen)}
            type="button"
          >
            <BiChevronRight aria-hidden className="rv-row-chevron" size={20} />
            <span />
            {name}
          </button>
        )}
        <span aria-live="polite" className="rv-row-price">
          {estimate !== undefined ? (
            <>
              <AnimatedPrice className="rv-total-figure" text={`${estimate.totalText} /month`} />
              {estimate.usage && (
                <Tooltip
                  content="AWS bills requests, data sent to visitors, and growing storage separately based on usage."
                  maxWidth={280}
                  placement="top-end"
                >
                  <span className="rv-usage-tag">+ usage</span>
                </Tooltip>
              )}
              {isSleeping && estimate.asleepText !== undefined && (
                <span className="rv-total-asleep">{estimate.asleepText}/month asleep</span>
              )}
            </>
          ) : hasNoPrice ? (
            <span className="rv-total-missing">Estimate unavailable</span>
          ) : (
            <span aria-label="Estimating cost" className="rv-skeleton rv-skeleton--total" />
          )}
        </span>
      </div>
      {examples !== undefined && (
        <Expand id={id} isOpen={isOpen}>
          <div className="rv-traffic">
            <p className="rv-traffic-title">
              With traffic
              <InfoTip about="traffic estimates">
                These totals add the cost of requests lasting 100 ms each to the fixed estimate. AWS bills data sent to
                visitors separately.
              </InfoTip>
            </p>
            <dl className="rv-traffic-rows">
              {examples.map((example) => (
                <div key={example.requests}>
                  <dt>{requestCount(example.requests)} requests/month</dt>
                  <dd>~{money(example.total)}/mo</dd>
                </div>
              ))}
            </dl>
          </div>
        </Expand>
      )}
    </section>
  );
}
