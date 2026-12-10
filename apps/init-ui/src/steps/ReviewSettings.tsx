import {
  SETTING_GROUP_LABELS,
  SETTING_GROUPS,
  isDomainName,
  type ResourceSetting,
  type SettingValue
} from '@stacktape/config-inference/compose/resource-settings';
import { RadioGroup } from '@stacktape/ui-react/radio-group';
import { ResourceIcon } from '@stacktape/ui-react/resource-icon';
import { getResourceVisual, RESOURCE_CATEGORY_COLORS } from '@stacktape/ui-react/resource-icon/catalog';
import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { Switch } from '@stacktape/ui-react/switch';
import { Tabs } from '@stacktape/ui-react/tabs';
import { TextField } from '@stacktape/ui-react/text-field';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BiChevronDown, BiChevronLeft, BiChevronRight, BiErrorCircle, BiKey } from 'react-icons/bi';
import { AnimatedPrice } from '../components/AnimatedPrice';
import { Expand } from '../components/Expand';
import { InfoTip } from '../components/InfoTip';
import type { CostLine, WizardState } from '../session';
import type { ResourceStory } from '../workspace/resource-story';
import {
  breakdownAmounts,
  costLineLabel,
  costLinesOf,
  exactMoney,
  keyedLines,
  money,
  optionPrice,
  perMillionRequests,
  requestCount,
  resourcePrice,
  SECRET_MONTHLY,
  trafficExamples,
  usageRate,
  type Estimate
} from './review-costs';
import { awsServiceOf, isKnownResourceType, PUBLIC_DATABASE_ABOUT, resourceFacts } from './review-model';

type Price = NonNullable<NonNullable<WizardState['composition']>['price']>;
type Resource = { type: string; properties: Record<string, unknown> };

/** A resource's colour: its category's, the same the diagram paints it in. */
export const categoryColor = (type: string): string =>
  RESOURCE_CATEGORY_COLORS[getResourceVisual(type)?.category ?? 'neutral'];

// ── One setting ─────────────────────────────────────────────────────────────────────────────────

/** A setting's plain name with AWS's under it. The help mark beside it says what it does and what it costs. */
function SettingName({ setting }: { setting: ResourceSetting }) {
  return (
    <div className="rv-setting-label">
      <span className="rv-setting-name">
        {setting.label}
        <InfoTip about={setting.label.toLowerCase()}>{setting.about}</InfoTip>
      </span>
      <span className="rv-setting-term" title={`properties.${setting.path}`}>
        {setting.awsTerm}
      </span>
    </div>
  );
}

type ControlProps = {
  resourceName: string;
  setting: ResourceSetting;
  value: SettingValue;
  price: Price | undefined;
  disabled: boolean;
  onChange: (value: SettingValue) => void;
};

/**
 * A few short options side by side. A priced setting's options are two lines, the option and what it would change the
 * price by, so an option is as wide with a price as without one and the control does not move under the pointer.
 */
function Segmented({ resourceName, setting, value, price, disabled, onChange }: ControlProps) {
  return (
    <Tabs
      appearance="segmented"
      ariaLabel={setting.label}
      className={setting.priced ? 'rv-segmented rv-segmented--priced' : 'rv-segmented'}
      disabled={disabled}
      onValueChange={(next) => {
        const option = setting.options.find((candidate) => String(candidate.value) === next);
        if (option !== undefined) onChange(option.value);
      }}
      size="small"
      tabs={setting.options.map((option) => {
        const delta = option.value === value ? undefined : optionPrice(price, resourceName, setting, option.value);
        const text = (
          <span className="rv-option">
            <span>{option.label}</span>
            {setting.priced && <span className="rv-option-price">{delta?.text ?? ' '}</span>}
          </span>
        );
        const help = option.disabledReason ?? option.detail;
        return {
          value: String(option.value),
          disabled: option.disabledReason !== undefined,
          label:
            help === undefined ? (
              text
            ) : (
              <Tooltip content={help} maxWidth={280} placement="top">
                {text}
              </Tooltip>
            )
        };
      })}
      value={String(value)}
      width="fit"
    />
  );
}

/** Many options, or long ones (an engine version, storage sizes with their prices): a select. */
function Dropdown({ resourceName, setting, value, price, disabled, onChange }: ControlProps) {
  const options: Array<SelectOption<string>> = setting.options.map((option) => {
    const delta = option.value === value ? undefined : optionPrice(price, resourceName, setting, option.value);
    return {
      value: String(option.value),
      label: (
        <span className="rv-select-option">
          <span>
            {option.label}
            {option.detail !== undefined && <span className="rv-select-detail"> {option.detail}</span>}
          </span>
          {delta !== undefined && <span className="rv-option-price">{delta.text}</span>}
        </span>
      ),
      searchText: option.label,
      valueLabel: option.label,
      isDisabled: option.disabledReason !== undefined
    };
  });
  return (
    <Select
      disabled={disabled}
      hideLabel
      label={setting.label}
      name={`${setting.id}`}
      onChange={(picked) => {
        if (picked === null || Array.isArray(picked)) return;
        const option = setting.options.find(
          (candidate) => String(candidate.value) === (picked as SelectOption<string>).value
        );
        if (option !== undefined) onChange(option.value);
      }}
      options={options}
      reserveMessageSpace={false}
      value={options.find((option) => option.value === String(value)) ?? null}
      width={setting.priced ? 200 : 150}
    />
  );
}

/** On or off, with what turning it on (or off) would change the price by. */
function Toggle({ resourceName, setting, value, price, disabled, onChange }: ControlProps) {
  const other = !(value === true);
  const delta = optionPrice(price, resourceName, setting, other);
  return (
    <span className="rv-toggle">
      {delta !== undefined && <span className="rv-option-price">{delta.text}</span>}
      <Switch
        checked={value === true}
        disabled={disabled}
        label={setting.label}
        onCheckedChange={(checked) => onChange(checked)}
      />
    </span>
  );
}

/**
 * The real AWS sizes, each with what it has and what it costs a month: the size list the "Small / Standard / Large"
 * choice became. A Lambda memory list shows what a million requests would cost instead, since it is billed by use.
 */
function SizeList({
  resourceName,
  setting,
  value,
  price,
  disabled,
  onChange,
  lines,
  hasNoPrice
}: ControlProps & { lines: Price['lines']; hasNoPrice: boolean }) {
  const ownLines = lines?.[resourceName] ?? [];
  // One name column for the list, as wide as its longest name, so the details and prices line up.
  const nameWidth = Math.max(...setting.options.map((option) => option.label.length));
  return (
    <RadioGroup
      style={{ '--rv-size-name': `${nameWidth}ch` } as CSSProperties}
      className="rv-sizes"
      disabled={disabled}
      name={`${resourceName}-${setting.id}`}
      onValueChange={(next) => {
        const option = setting.options.find((candidate) => candidate.value === next);
        if (option !== undefined) onChange(option.value);
      }}
      options={setting.options.map((option) => {
        const amount = optionPrice(price, resourceName, setting, option.value);
        const perMillion =
          amount === undefined && typeof option.value === 'number' && setting.id === 'memory'
            ? perMillionRequests(ownLines, option.value)
            : undefined;
        return {
          value: option.value as string | number,
          disabled: option.disabledReason !== undefined,
          label: (
            <span className="rv-size">
              <span className="rv-size-name">{option.label}</span>
              <span className="rv-size-detail">
                {option.detail}
                {option.tag !== undefined && <span className="rv-size-tag">{option.tag}</span>}
              </span>
              <span className="rv-size-price">
                {amount !== undefined ? (
                  amount.text
                ) : perMillion !== undefined ? (
                  <Tooltip content="For a million requests of 100 ms each" maxWidth={240} placement="top">
                    <span>{exactMoney(perMillion)} / 1M req</span>
                  </Tooltip>
                ) : price === undefined && setting.priced && !hasNoPrice ? (
                  <span aria-hidden className="rv-skeleton" />
                ) : null}
              </span>
            </span>
          )
        };
      })}
      value={value as string | number}
    />
  );
}

/**
 * A domain, saved with Enter or by leaving the field, like every other setting; empty means none. The line under it
 * is always there: what is wrong with what was typed, or what a domain needs on AWS.
 */
function DomainField({ setting, value, disabled, onChange }: ControlProps) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const trimmed = draft.trim().toLowerCase();
  const invalid = trimmed !== '' && !isDomainName(trimmed);
  const save = () => {
    if (!invalid && trimmed !== String(value)) onChange(trimmed);
  };
  return (
    <form
      className="rv-domain"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <TextField
        aria-invalid={invalid}
        aria-label={setting.label}
        disabled={disabled}
        onBlur={save}
        onChange={(event) => setDraft(event.target.value)}
        placeholder="app.example.com"
        reserveMessageSpace={false}
        spellCheck={false}
        value={draft}
      />
      <p className="rv-domain-note" data-tone={invalid ? 'error' : undefined} role={invalid ? 'alert' : undefined}>
        {invalid
          ? 'A domain like app.example.com'
          : trimmed === ''
            ? ' '
            : 'Needs a Route 53 hosted zone for this domain in the AWS account you deploy to'}
      </p>
    </form>
  );
}

const isShortChoice = (setting: ResourceSetting) =>
  // Priced options carry their price under them: more than three no longer fit side by side.
  setting.options.length <= (setting.priced ? 3 : 5) &&
  setting.options.reduce((sum, option) => sum + option.label.length, 0) <= 34 &&
  setting.id !== 'version';

/**
 * One setting: its name, its control, and under them only what is about this setting alone (why this one cannot be
 * changed, what its current value means in money). Why nothing can be changed is said once, at the top of the panel.
 */
export function SettingRow({
  resourceName,
  setting,
  value,
  price,
  disabled,
  reason,
  note,
  hasNoPrice = false,
  isMarked = false,
  onChange
}: {
  resourceName: string;
  setting: ResourceSetting;
  value: SettingValue;
  price: Price | undefined;
  /** Nothing can be changed right now; the panel says why. */
  disabled: boolean;
  /** Why this one setting cannot be changed, when the others can. */
  reason?: string | undefined;
  /** A consequence of the current value, in a line that is always there for this setting. */
  note?: ReactNode;
  hasNoPrice?: boolean;
  /** The setting a click elsewhere pointed at: brought into view and lit for a moment. */
  isMarked?: boolean;
  onChange: (value: SettingValue) => void;
}) {
  const own = setting.disabledReason ?? reason;
  const props: ControlProps = {
    resourceName,
    setting,
    value,
    price,
    disabled: disabled || own !== undefined,
    onChange
  };
  const wide = setting.control === 'size' || setting.control === 'domain';
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (isMarked) row.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [isMarked]);
  return (
    <div
      className="rv-setting"
      data-control={setting.control}
      data-marked={isMarked ? 'true' : undefined}
      data-setting={setting.id}
      data-wide={wide ? 'true' : undefined}
      ref={row}
    >
      <SettingName setting={setting} />
      <div className="rv-setting-control">
        {setting.control === 'size' ? (
          <SizeList {...props} hasNoPrice={hasNoPrice} lines={price?.lines} />
        ) : setting.control === 'toggle' ? (
          <Toggle {...props} />
        ) : setting.control === 'domain' ? (
          <DomainField {...props} />
        ) : isShortChoice(setting) ? (
          <Segmented {...props} />
        ) : (
          <Dropdown {...props} />
        )}
      </div>
      {own !== undefined && <p className="rv-setting-reason">{own}</p>}
      {note !== undefined && note !== null && note !== false && <p className="rv-setting-reason">{note}</p>}
    </div>
  );
}

// ── A resource ──────────────────────────────────────────────────────────────────────────────────

/** What the resource costs a month: its fixed amount, "+ usage" when part is billed by use, or "Pay per use". */
export function ResourcePrice({
  price,
  name,
  hasNoPrice = false
}: {
  price: Price | undefined;
  name: string;
  /** There is no estimate and none is coming: nothing shows, rather than a bar that never fills. */
  hasNoPrice?: boolean;
}) {
  const own = resourcePrice(price, name);
  if (price === undefined) return hasNoPrice ? null : <span aria-hidden className="rv-skeleton rv-skeleton--price" />;
  if (own === undefined) return <span className="rv-price rv-price--muted">No price</span>;
  if (own.amount === undefined) return <span className="rv-price rv-price--muted">{own.text}</span>;
  return (
    <span className="rv-price">
      <AnimatedPrice text={own.text.replace('/mo', ' /mo')} />
      {own.usage && <span className="rv-price-usage">+ usage</span>}
    </span>
  );
}

/** What the amount at the configured maximum is the price of, by the kind of resource that scales. */
const maximumLabel = (type: string): string =>
  type === 'relational-database' ? 'With storage grown to its limit' : 'With every copy running';

/**
 * What a resource's price is made of, for the help mark beside it: the instance, its storage, the public address, then
 * the rates of what is billed by use. The fixed lines add up to the amount beside the mark.
 */
function PriceBreakdown({
  lines,
  amount,
  memory,
  upTo,
  type
}: {
  lines: readonly CostLine[];
  /** The resource's fixed monthly amount, as its row shows it. */
  amount: number | undefined;
  memory: number | undefined;
  /** The fixed monthly amount at the configured scaling maximum, for a resource that scales. */
  upTo: number | undefined;
  type: string;
}) {
  const perMillion = memory === undefined ? undefined : perMillionRequests(lines, memory);
  const amounts = breakdownAmounts(lines, amount);
  return (
    <dl className="rv-breakdown">
      {keyedLines(lines).map(({ line, key }, index) => (
        <div data-usage={line.monthly === undefined ? 'true' : undefined} key={key}>
          <dt>{costLineLabel(line)}</dt>
          <dd>{line.monthly === undefined ? (usageRate(line) ?? 'By use') : `${amounts[index]}/mo`}</dd>
        </div>
      ))}
      {upTo !== undefined && (
        <div data-example="true">
          <dt>{maximumLabel(type)}</dt>
          <dd>up to {money(upTo)}/mo</dd>
        </div>
      )}
      {perMillion !== undefined && (
        <div data-example="true">
          <dt>A million requests at 100 ms</dt>
          <dd>≈ {exactMoney(perMillion)}</dd>
        </div>
      )}
    </dl>
  );
}

/** Where an alarm of this file shows up: the alarms init writes name no one to tell. */
const ALERTS_ABOUT =
  'An alarm shows in CloudWatch in your AWS account. It is sent nowhere until you add a target to it (an email address, a Slack channel) in stacktape.yml or in the Stacktape Console.';

export type ResourcePanelProps = {
  name: string;
  resource: Resource;
  story: ResourceStory | undefined;
  settings: ResourceSetting[];
  price: Price | undefined;
  /** There is no estimate for this file and none is coming. */
  hasNoPrice: boolean;
  /** Why nothing can be changed right now (disconnected, deploying, the file cannot be read), said once. */
  lockedReason: string | undefined;
  /** A change is on its way: the controls wait for a moment, and nothing is said about it. */
  isBusy: boolean;
  /** stacktape.yml has the user's edits: settings write into them, but a change that recomposes the file waits. */
  isEdited: boolean;
  /** Values just picked, shown until the file says them. */
  pending: Readonly<Record<string, SettingValue>>;
  /** The setting a click on the picture pointed at. */
  markedSetting?: string | undefined;
  /** What the link back says: the rows are beside the panel ("Overview") or under it was a list ("All resources"). */
  backLabel: string;
  /** Settings of another resource that decide about this one (the database's network, for its access server). */
  related?: ReactNode;
  onSetting: (setting: string, value: SettingValue) => void;
  /** Back to all resources. */
  onBack: () => void;
};

/**
 * Everything about one resource: what it is, what it runs on and costs (the help mark beside the price says what the
 * price is made of), and every setting it has, grouped, with the rare ones under "More settings". Its head stays in
 * view while the settings scroll, so the way back and the price are always there.
 */
export function ResourcePanel({
  name,
  resource,
  story,
  settings,
  price,
  hasNoPrice,
  lockedReason,
  isBusy,
  isEdited,
  pending,
  markedSetting,
  backLabel,
  related,
  onSetting,
  onBack
}: ResourcePanelProps) {
  const folded = settings.filter((setting) => setting.advanced);
  // A setting pointed at from outside is shown even when it is one of the rare ones.
  const [showAdvanced, setShowAdvanced] = useState(false);
  const advancedOpen = showAdvanced || folded.some((setting) => setting.id === markedSetting);
  const advancedId = useId();
  const memory = settings.find((setting) => setting.id === 'memory')?.value;
  const service = awsServiceOf(resource);
  const lines = costLinesOf(price, name);
  const isKnown = isKnownResourceType(resource.type);
  const reasonFor = (setting: ResourceSetting) =>
    lockedReason === undefined && isEdited && setting.preference !== undefined
      ? 'Not while the file has your edits: this one adds or removes resources'
      : undefined;
  const noteFor = (setting: ResourceSetting) => {
    const upTo = price?.resourceUpTo?.[name];
    return setting.id === 'maxInstances' && upTo !== undefined
      ? `Up to ${money(upTo)}/mo while every copy runs`
      : undefined;
  };

  // Opened from a row or the picture, the keyboard is at the way back; the panel takes Escape for the same.
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus({ preventScroll: true }), []);

  const row = (setting: ResourceSetting) => (
    <SettingRow
      disabled={lockedReason !== undefined || isBusy}
      hasNoPrice={hasNoPrice}
      isMarked={setting.id === markedSetting}
      key={setting.id}
      note={noteFor(setting)}
      onChange={(value) => onSetting(setting.id, value)}
      price={price}
      reason={reasonFor(setting)}
      resourceName={name}
      setting={setting}
      value={pending[setting.id] ?? setting.value}
    />
  );
  const groups = (shown: ResourceSetting[]) =>
    SETTING_GROUPS.map((group) => {
      const inGroup = shown.filter((setting) => setting.group === group);
      if (inGroup.length === 0) return null;
      return (
        <section aria-label={SETTING_GROUP_LABELS[group]} className="rv-group" key={group}>
          <h3 className="rv-group-title">
            {SETTING_GROUP_LABELS[group]}
            {group === 'alerts' && <InfoTip about="alerts">{ALERTS_ABOUT}</InfoTip>}
          </h3>
          {inGroup.map(row)}
        </section>
      );
    });

  return (
    <div
      className="rv-resource"
      onKeyDown={(event) => {
        // A menu, a tooltip or a field takes its own Escape first.
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        if (event.target instanceof Element && event.target.closest('[aria-expanded="true"], [role="listbox"]')) return;
        event.stopPropagation();
        onBack();
      }}
      role="presentation"
    >
      <header className="rv-resource-head">
        <button className="rv-back" onClick={onBack} ref={back} type="button">
          <BiChevronLeft aria-hidden size={18} />
          {backLabel}
        </button>
        <div className="rv-resource-title">
          <ResourceTile type={resource.type} />
          <h2 className="rv-resource-name">{isKnown ? (story?.plainName ?? name) : name}</h2>
          <span className="rv-resource-price">
            {isKnown && <ResourcePrice hasNoPrice={hasNoPrice} name={name} price={price} />}
            {isKnown && lines.length > 0 && (
              <InfoTip about="the price" placement="bottom-end">
                <PriceBreakdown
                  amount={price?.resourceFlat?.[name]}
                  lines={lines}
                  memory={typeof memory === 'number' ? memory : undefined}
                  type={resource.type}
                  upTo={price?.resourceUpTo?.[name]}
                />
              </InfoTip>
            )}
          </span>
          {lockedReason === undefined ? (
            <p className="rv-resource-sub">
              <code>{name}</code>
              {service !== undefined && <span> · {service}</span>}
            </p>
          ) : (
            <output className="rv-resource-sub rv-resource-locked">
              <BiErrorCircle aria-hidden size={14} />
              {lockedReason}
            </output>
          )}
        </div>
      </header>

      {groups(settings.filter((setting) => !setting.advanced))}
      {related}
      {settings.length === 0 && (
        <p className="rv-empty">
          {isKnown ? (
            'Nothing to set here. Edit its block in the file for anything else.'
          ) : (
            <>
              Stacktape has no resource type <code>{resource.type}</code>. Correct <code>type</code> in its block.
            </>
          )}
        </p>
      )}
      {folded.length > 0 && (
        <>
          <button
            aria-controls={advancedId}
            aria-expanded={advancedOpen}
            className="rv-more"
            onClick={() => setShowAdvanced(!advancedOpen)}
            type="button"
          >
            <span>More settings</span>
            <span className="rv-more-names">{folded.map((setting) => setting.label).join(' · ')}</span>
            <BiChevronDown aria-hidden size={18} />
          </button>
          <Expand id={advancedId} isOpen={advancedOpen}>
            {groups(folded)}
          </Expand>
        </>
      )}
    </div>
  );
}

/** A resource's icon on a tile of its diagram colour, the same in its row and at the top of its settings. */
function ResourceTile({ type, size = 'large' }: { type: string; size?: 'large' | 'small' }) {
  return (
    <span
      aria-hidden
      className="rv-tile"
      data-size={size}
      style={{ '--rv-tone': categoryColor(type) } as CSSProperties}
    >
      <ResourceIcon resourceType={type} size={size === 'large' ? 22 : 20} />
    </span>
  );
}

// ── All resources ───────────────────────────────────────────────────────────────────────────────

export type ResourceEntry = {
  name: string;
  resource: Resource;
  title: string;
  settings: ResourceSetting[];
};

/** Something the app needs that the deploy does not create: its name, the settings it is read from, what to do. */
export type ExternalEntry = { name: string; label: string; variables: string[]; about: string | undefined };

/**
 * A row per resource, in the one order every screen uses: what it is, what the money buys, its price. A row opens
 * that resource's settings and stays where it is whatever is changed. After them, what the price also holds (the
 * stored secrets) and what the app needs that this deploy does not create, so nothing the reader has to know about is
 * further down the page than the list.
 */
export function ResourceRows({
  entries,
  external,
  estimate,
  price,
  hasNoPrice,
  hovered,
  selected,
  onSelect,
  rowRef
}: {
  entries: readonly ResourceEntry[];
  external: readonly ExternalEntry[];
  estimate: Estimate | undefined;
  price: Price | undefined;
  hasNoPrice: boolean;
  /** The resource the pointer is on in the picture: its row lights up with it. */
  hovered: string | undefined;
  /** The resource whose settings are open beside the list. */
  selected: string | undefined;
  onSelect: (name: string) => void;
  /** Hands each row's button to the page, which gives the keyboard back to the row a panel was opened from. */
  rowRef: (name: string, element: HTMLButtonElement | null) => void;
}) {
  return (
    <section aria-label="Resources" className="rv-group rv-list" data-dense={entries.length > 4 ? 'true' : undefined}>
      <h3 className="rv-group-title">Resources</h3>
      <ul aria-label="Resources" className="rv-rows">
        {entries.map((entry) => {
          const isKnown = isKnownResourceType(entry.resource.type);
          const facts = resourceFacts(entry.resource, entry.settings);
          const isPublic = facts.endsWith(' · public address');
          return (
            <li key={entry.name}>
              <button
                aria-current={entry.name === selected ? 'true' : undefined}
                className="rv-row"
                data-hovered={entry.name === hovered ? 'true' : undefined}
                data-unknown={isKnown ? undefined : 'true'}
                onClick={() => onSelect(entry.name)}
                ref={(element) => rowRef(entry.name, element)}
                type="button"
              >
                <ResourceTile size="small" type={entry.resource.type} />
                <span className="rv-row-name">
                  <strong>{isKnown ? entry.title : entry.name}</strong>
                  <small>
                    {isPublic ? (
                      <>
                        {facts.slice(0, -'public address'.length)}
                        <Tooltip content={PUBLIC_DATABASE_ABOUT} maxWidth={300} placement="bottom">
                          <span className="rv-row-public">public address</span>
                        </Tooltip>
                      </>
                    ) : (
                      facts
                    )}
                  </small>
                </span>
                {isKnown ? (
                  <ResourcePrice hasNoPrice={hasNoPrice} name={entry.name} price={price} />
                ) : (
                  <span className="rv-price rv-price--muted">No price</span>
                )}
                <BiChevronRight aria-hidden className="rv-row-chevron" size={20} />
              </button>
            </li>
          );
        })}
        {estimate?.secrets !== undefined && (
          <li>
            <div className="rv-row rv-row--plain">
              <span aria-hidden className="rv-tile" data-size="small">
                <BiKey size={18} />
              </span>
              <span className="rv-row-name">
                <strong>
                  {estimate.secrets.count} {estimate.secrets.count === 1 ? 'secret' : 'secrets'}
                </strong>
                <small>AWS Secrets Manager</small>
              </span>
              <span className="rv-price">
                <AnimatedPrice text={estimate.secrets.text.replace('/mo', ' /mo')} />
              </span>
              <InfoTip about="the secrets" placement="bottom-end">
                Every value the file reads with <code>$Secret</code> is stored in AWS Secrets Manager in your account,
                which charges ${SECRET_MONTHLY.toFixed(2)} a month for each. The next step asks for the ones only you
                know.
              </InfoTip>
            </div>
          </li>
        )}
        {external.map((entry) => (
          <li key={entry.name}>
            <div className="rv-row rv-row--plain rv-row--external">
              <span className="rv-row-name">
                <strong>{entry.label}</strong>
                <small>
                  Not created by Stacktape
                  {entry.variables.map((variable) => (
                    <code key={variable}> · {variable}</code>
                  ))}
                </small>
              </span>
              <span className="rv-price rv-price--muted">Not in the price</span>
              {entry.about !== undefined && (
                <InfoTip about={entry.label} placement="bottom-end">
                  {entry.about}
                </InfoTip>
              )}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── The money ───────────────────────────────────────────────────────────────────────────────────

/**
 * The monthly estimate: the total the rows add up to, what it leaves out, and what traffic would add. The bottom bar
 * repeats the total while this is scrolled away or a resource is open; here it is explained.
 */
export function CostCard({
  entries,
  estimate,
  price,
  hasNoPrice,
  notIncluded
}: {
  entries: readonly ResourceEntry[];
  estimate: Estimate | undefined;
  price: Price | undefined;
  hasNoPrice: boolean;
  /** What the app needs that is bought elsewhere: "RabbitMQ and NATS". */
  notIncluded: string | undefined;
}) {
  const unpriced = estimate?.unpriced ?? [];
  return (
    <section aria-label="Monthly cost" className="rv-costs">
      <p className="rv-eyebrow">Estimated monthly cost</p>
      <p className="rv-total">
        {estimate !== undefined ? (
          <>
            <AnimatedPrice className="rv-total-figure" text={`${estimate.totalText} /month`} />
            {estimate.usage && (
              <Tooltip
                content="Requests, data sent to visitors and storage that grows are billed on top, by use."
                maxWidth={280}
                placement="bottom"
              >
                <span className="rv-usage-tag">+ usage</span>
              </Tooltip>
            )}
          </>
        ) : hasNoPrice ? (
          <span className="rv-total-missing">No estimate for this file</span>
        ) : (
          <span aria-label="Pricing" className="rv-skeleton rv-skeleton--total" />
        )}
      </p>
      {estimate !== undefined && (
        <p className="rv-costs-note">
          {unpriced.length > 0 ? (
            <span className="rv-costs-warn">
              Without{' '}
              {unpriced.map((name) => (
                <code key={name}>{name}</code>
              ))}
              , which has no price.{' '}
            </span>
          ) : null}
          AWS list prices in {estimate.region}
          {notIncluded !== undefined && <> · {notIncluded} not included</>}
        </p>
      )}
      <TrafficExamples entries={entries} price={price} />
    </section>
  );
}

/**
 * "+ usage" in numbers: the month's total at a hundred thousand, a million and ten million requests, for a stack with
 * anything billed per request.
 */
function TrafficExamples({ entries, price }: { entries: readonly ResourceEntry[]; price: Price | undefined }) {
  const examples = trafficExamples(
    price,
    entries.map((entry) => {
      const memory = entry.settings.find((setting) => setting.id === 'memory')?.value;
      return { name: entry.name, ...(typeof memory === 'number' ? { memoryMb: memory } : {}) };
    })
  );
  if (examples === undefined) return null;
  return (
    <div className="rv-traffic">
      <p className="rv-traffic-title">
        With traffic
        <InfoTip about="the traffic estimate" placement="bottom-start">
          The fixed amount plus requests at 100 ms each. Data sent out to visitors is billed on top (the first 100 GB a
          month are free).
        </InfoTip>
      </p>
      <dl className="rv-traffic-rows">
        {examples.map((example) => (
          <div key={example.requests}>
            <dt>{requestCount(example.requests)} requests a month</dt>
            <dd>≈ {money(example.total)}/mo</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** A section of the overview with a small heading, the same look as a resource's setting groups. */
export function OverviewSection({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section aria-label={title} className="rv-group">
      <h3 className="rv-group-title">{title}</h3>
      {note !== undefined && <p className="rv-group-note">{note}</p>}
      {children}
    </section>
  );
}

/** A plain row for the overview's own settings (region, the analysis's choices): the name, its help, the control. */
export function PlainSettingRow({
  label,
  about,
  children,
  wide = false
}: {
  label: string;
  about: ReactNode;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className="rv-setting" data-wide={wide ? 'true' : undefined}>
      <div className="rv-setting-label">
        <span className="rv-setting-name">
          {label}
          <InfoTip about={label.toLowerCase()}>{about}</InfoTip>
        </span>
      </div>
      <div className="rv-setting-control">{children}</div>
    </div>
  );
}
