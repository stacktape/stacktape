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
import { BiChevronLeft, BiChevronRight, BiErrorCircle, BiKey, BiNetworkChart } from 'react-icons/bi';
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
        {/* An alarm's rule is the line under its name, and the group's mark says where alarms go. */}
        {setting.group !== 'alerts' && <InfoTip about={setting.label.toLowerCase()}>{setting.about}</InfoTip>}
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
 * A few short options side by side. A priced setting's options have room for two lines, the option and what it would
 * change the price by, so the control is one size with a price and without one and does not move under the pointer.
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
            {delta !== undefined && <span className="rv-option-price">{delta.text}</span>}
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
      // A list that does not fit below opens upwards whole, instead of being cut by the window above the bar.
      minMenuHeight={300}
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

/**
 * On or off, with what turning it on would add. Nothing stands beside a switch that is on: a minus there reads as a
 * discount for having it.
 */
function Toggle({ resourceName, setting, value, price, disabled, onChange }: ControlProps) {
  const delta = value === true ? undefined : optionPrice(price, resourceName, setting, true);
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
                  <Tooltip content="Estimated cost for 1M requests at 100 ms each" maxWidth={300} placement="top">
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
          ? 'Enter a valid domain, like app.example.com.'
          : trimmed === ''
            ? '\u00A0'
            : 'Your AWS account needs a Route 53 hosted zone for this domain.'}
      </p>
    </form>
  );
}

const labelLength = (setting: ResourceSetting) => setting.options.reduce((sum, option) => sum + option.label.length, 0);

const isShortChoice = (setting: ResourceSetting) =>
  // Priced options carry their price under them: more than three no longer fit side by side.
  setting.options.length <= (setting.priced ? 3 : 5) && labelLength(setting) <= 34 && setting.id !== 'version';

/**
 * Whether a setting's control goes under its name. Decided by the setting, never by what happens to fit: a control
 * that is beside its name stays there whatever is picked, priced or disabled.
 */
const goesBelow = (setting: ResourceSetting) =>
  setting.control === 'size' ||
  setting.control === 'domain' ||
  // Options side by side always sit under the name, at its edge; a switch or a select is the one control beside it.
  (setting.control === 'choice' && isShortChoice(setting));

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
  isReasonSaid = false,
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
  /** The setting above in the same group is off for the same reason, and says it: once for the group. */
  isReasonSaid?: boolean;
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
  const wide = goesBelow(setting);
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
      {own !== undefined && !isReasonSaid && <p className="rv-setting-reason">{own}</p>}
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
  if (own === undefined) return <span className="rv-price rv-price--muted">Unknown</span>;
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
  type === 'relational-database' ? 'With storage at its limit' : 'With all copies running';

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
          <dd>{line.monthly === undefined ? (usageRate(line) ?? 'Pay per use') : `${amounts[index]}/mo`}</dd>
        </div>
      ))}
      {amount !== undefined && lines.filter((line) => line.monthly !== undefined).length > 1 && (
        <div data-total="true">
          <dt>Fixed total</dt>
          <dd>{money(amount)}/mo</dd>
        </div>
      )}
      {upTo !== undefined && (
        <div data-example="true">
          <dt>{maximumLabel(type)}</dt>
          <dd>Up to {money(upTo)}/mo</dd>
        </div>
      )}
      {perMillion !== undefined && (
        <div data-example="true">
          <dt>1M requests at 100 ms each</dt>
          <dd>~{exactMoney(perMillion)}</dd>
        </div>
      )}
    </dl>
  );
}

/** Where an alarm of this file shows up: the alarms init writes name no one to tell. */
const ALERTS_ABOUT =
  "Alerts check every 5 minutes and appear in CloudWatch in your AWS account. They don't notify anyone until you add email or Slack in the config or the Console.";

export type ResourcePanelProps = {
  name: string;
  resource: Resource;
  story: ResourceStory | undefined;
  settings: ResourceSetting[];
  price: Price | undefined;
  /** There is no estimate for this file and none is coming. */
  hasNoPrice: boolean;
  /** Why nothing can be changed right now (disconnected, deploying, the file has a problem), said once. */
  lockedReason: string | undefined;
  /** Settings the user's own code in stacktape.ts decides. */
  setByCode: readonly string[];
  /** The file's name, for saying where such a setting is decided. */
  filename: string;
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
  setByCode,
  filename,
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
    setByCode.includes(setting.id) ? `Set by code in ${filename}` : undefined;
  const copies = pending.minInstances ?? settings.find((setting) => setting.id === 'minInstances')?.value;
  const noteFor = (setting: ResourceSetting) => {
    const upTo = price?.resourceUpTo?.[name];
    if (setting.id === 'maxInstances' && upTo !== undefined) return `Up to ${money(upTo)}/month while all copies run`;
    // A size's price is the resource's, so with two copies every size costs twice as much: say that it is.
    if (setting.control === 'size' && typeof copies === 'number' && copies > 1)
      return `Prices are for ${copies} copies`;
    return undefined;
  };

  // Opened from a row or the picture, the keyboard is at the way back; the panel takes Escape for the same.
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => back.current?.focus({ preventScroll: true }), []);

  const reasonOf = (setting: ResourceSetting) => setting.disabledReason ?? reasonFor(setting);
  const row = (setting: ResourceSetting, index = 0, inGroup: readonly ResourceSetting[] = []) => (
    <SettingRow
      disabled={lockedReason !== undefined}
      hasNoPrice={hasNoPrice}
      isMarked={setting.id === markedSetting}
      isReasonSaid={
        reasonOf(setting) !== undefined &&
        inGroup.slice(0, index).some((earlier) => reasonOf(earlier) === reasonOf(setting))
      }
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
        // An open help text is what Escape closes; the panel stays.
        if (document.querySelector('.stp-ui-tooltip') !== null) return;
        event.stopPropagation();
        onBack();
      }}
      role="presentation"
    >
      <header className="rv-resource-head">
        <div className="rv-resource-nav">
          <button className="rv-back" onClick={onBack} ref={back} type="button">
            <BiChevronLeft aria-hidden size={18} />
            {backLabel}
          </button>
          {/* Why nothing here can be changed right now, said once. */}
          {lockedReason !== undefined && (
            <output className="rv-locked">
              <BiErrorCircle aria-hidden size={14} />
              {lockedReason}
            </output>
          )}
        </div>
        <div className="rv-resource-title">
          <ResourceTile type={resource.type} />
          <h2 className="rv-resource-name">{isKnown ? (story?.plainName ?? name) : name}</h2>
          <span className="rv-resource-price">
            {isKnown && <ResourcePrice hasNoPrice={hasNoPrice} name={name} price={price} />}
            {isKnown && lines.length > 0 && (
              <InfoTip about="this estimate" placement="bottom-end">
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
          <p className="rv-resource-sub" title={service === undefined ? name : `${name} · ${service}`}>
            <code>{name}</code>
            {service !== undefined && <span> · {service}</span>}
          </p>
        </div>
      </header>

      {groups(settings.filter((setting) => !setting.advanced))}
      {related}
      {settings.length === 0 && (
        <p className="rv-empty">
          {isKnown ? (
            'This resource has no settings here. Edit it directly in the file.'
          ) : (
            <>
              Stacktape doesn't recognize <code>{resource.type}</code>. Fix the resource type in the file.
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
            <BiChevronRight aria-hidden size={18} />
            <span className="rv-more-text">
              <span>More settings</span>
              <span className="rv-more-names">{folded.map((setting) => setting.label).join(' · ')}</span>
            </span>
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
  rowRef,
  attention,
  hint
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
  /** Choices the analysis made that it marked as worth checking: how many, and the way to them. */
  attention?: { count: number; onOpen: () => void } | undefined;
  /** How the list is used, said beside its name until it has been used once. */
  hint?: string | undefined;
}) {
  return (
    <section
      aria-label="Resources"
      className="rv-group rv-list"
      // Every line of the list counts: the secrets and what is not created take room under the picture too.
      data-dense={
        entries.length + external.length + (estimate?.shared.length ?? 0) + (estimate?.secrets === undefined ? 0 : 1) >
        4
          ? 'true'
          : undefined
      }
    >
      <h3 className="rv-group-title">
        Resources
        {hint !== undefined && <span className="rv-group-hint">{hint}</span>}
      </h3>
      <ul aria-label="Resources" className="rv-rows">
        {entries.map((entry) => {
          const isKnown = isKnownResourceType(entry.resource.type);
          const facts = resourceFacts(entry.resource, entry.settings);
          const isPublic = facts.endsWith(' · public');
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
                {isKnown ? (
                  <ResourcePrice hasNoPrice={hasNoPrice} name={entry.name} price={price} />
                ) : (
                  <span className="rv-price rv-price--muted">Unknown</span>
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
              <InfoTip about="secrets" placement="bottom-end">
                Each <code>$Secret</code> is stored in AWS Secrets Manager in your AWS account ($
                {SECRET_MONTHLY.toFixed(2)}/month each), including generated passwords. The Deploy step asks only for
                values you need to supply.
              </InfoTip>
            </div>
          </li>
        )}
        {(estimate?.shared ?? []).map((part) => (
          <li key={part.key}>
            <div className="rv-row rv-row--plain">
              <span aria-hidden className="rv-tile" data-size="small">
                <BiNetworkChart size={18} />
              </span>
              <span className="rv-row-name">
                <strong>{part.label}</strong>
                <small>{part.detail}</small>
              </span>
              <span className="rv-price">
                <AnimatedPrice text={part.text.replace('/mo', ' /mo')} />
              </span>
              <InfoTip about={part.label.toLowerCase()} placement="bottom-end">
                {part.about}
              </InfoTip>
            </div>
          </li>
        ))}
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
              {entry.about !== undefined && (
                <InfoTip about={entry.label} placement="bottom-end">
                  {entry.about}
                </InfoTip>
              )}
            </div>
          </li>
        ))}
      </ul>
      {attention !== undefined && (
        <button className="rv-attention" onClick={attention.onOpen} type="button">
          <BiErrorCircle aria-hidden size={16} />
          <span>
            {attention.count} {attention.count === 1 ? 'choice' : 'choices'} to check
          </span>
          <BiChevronRight aria-hidden size={18} />
        </button>
      )}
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
  const unpriced = estimate?.unpriced ?? [];
  return (
    <section aria-label="Estimated monthly cost" className="rv-costs">
      <p className="rv-eyebrow">Estimated monthly cost</p>
      <p className="rv-total">
        {estimate !== undefined ? (
          <>
            <AnimatedPrice className="rv-total-figure" text={`${estimate.totalText}/month`} />
            {estimate.usage && (
              <Tooltip
                content="AWS bills requests, data sent to visitors, and growing storage separately based on usage."
                maxWidth={280}
                placement="bottom"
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
      </p>
      {estimate !== undefined && (
        <p className="rv-costs-note">
          {unpriced.length > 0 ? (
            <span className="rv-costs-warn">
              Excludes{' '}
              {unpriced.map((name) => (
                <code key={name}>{name}</code>
              ))}{' '}
              (no estimate).{' '}
            </span>
          ) : null}
          AWS list prices in {estimate.region}
          {notIncluded !== undefined && <> · {notIncluded} not included</>}
        </p>
      )}
      <TrafficExamples entries={entries} fixed={estimate?.total} price={price} />
    </section>
  );
}

/**
 * "+ usage" in numbers: the month's total at a hundred thousand, a million and ten million requests, for a stack with
 * anything billed per request.
 */
function TrafficExamples({
  entries,
  price,
  fixed
}: {
  entries: readonly ResourceEntry[];
  price: Price | undefined;
  /** The total the card states. */
  fixed: number | undefined;
}) {
  const examples = trafficExamples(
    price,
    entries.map((entry) => {
      const memory = entry.settings.find((setting) => setting.id === 'memory')?.value;
      return { name: entry.name, ...(typeof memory === 'number' ? { memoryMb: memory } : {}) };
    }),
    { fixed }
  );
  if (examples === undefined) return null;
  return (
    <div className="rv-traffic">
      <p className="rv-traffic-title">
        With traffic
        <InfoTip about="traffic estimates" placement="bottom-start">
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
  );
}

/** A section of the overview with a small heading, the same look as a resource's setting groups. */
export function OverviewSection({
  title,
  count,
  id,
  children,
  note
}: {
  title: string;
  /** How many things the section holds, when the reader should know before scrolling. */
  count?: number | undefined;
  id?: string;
  children: ReactNode;
  note?: ReactNode;
}) {
  return (
    <section aria-label={title} className="rv-group" id={id}>
      <h3 className="rv-group-title">
        {title}
        {count !== undefined && <span className="rv-group-count">{count}</span>}
      </h3>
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
  wide = false,
  flag,
  onUse
}: {
  label: string;
  about: ReactNode;
  children: ReactNode;
  wide?: boolean;
  /** A word beside the name of a row the reader should check before deploying. */
  flag?: string | undefined;
  /** The control was used, by pointer or keyboard, whatever was picked. */
  onUse?: (() => void) | undefined;
}) {
  return (
    <div
      className="rv-setting"
      data-flagged={flag === undefined ? undefined : 'true'}
      data-wide={wide ? 'true' : undefined}
    >
      <div className="rv-setting-label">
        <span className="rv-setting-name">
          {label}
          {about !== '' && <InfoTip about={label.toLowerCase()}>{about}</InfoTip>}
          {flag !== undefined && <span className="rv-flag">{flag}</span>}
        </span>
      </div>
      <div
        className="rv-setting-control"
        onClickCapture={onUse}
        onKeyDownCapture={
          onUse === undefined
            ? undefined
            : (event) => {
                if (event.key !== 'Tab' && event.key !== 'Shift' && event.key !== 'Escape') onUse();
              }
        }
        role="presentation"
      >
        {children}
      </div>
    </div>
  );
}
