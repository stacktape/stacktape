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
import { BiChevronRight } from 'react-icons/bi';
import { AnimatedPrice } from '../components/AnimatedPrice';
import { Expand } from '../components/Expand';
import { InfoTip } from '../components/InfoTip';
import type { CostLine, WizardState } from '../session';
import {
  breakdownAmounts,
  costLineLabel,
  costLinesOf,
  exactMoney,
  keyedLines,
  money,
  optionPrice,
  perMillionRequests,
  resourcePrice,
  usageRate
} from './review-costs';
import { awsServiceOf, isKnownResourceType } from './review-model';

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
    if (!isMarked) return;
    // Once the resource it belongs to has opened (`Expand`), and the list has come to rest.
    const timer = setTimeout(() => row.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 340);
    return () => clearTimeout(timer);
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

export type ResourceSettingsProps = {
  name: string;
  resource: Resource;
  settings: ResourceSetting[];
  price: Price | undefined;
  /** There is no estimate for this file and none is coming. */
  hasNoPrice: boolean;
  /** Nothing can be changed right now; the top of the list says why. */
  isLocked: boolean;
  /** Settings the user's own code in stacktape.ts decides. */
  setByCode: readonly string[];
  /** The file's name, for saying where such a setting is decided. */
  filename: string;
  /** Values just picked, shown until the file says them. */
  pending: Readonly<Record<string, SettingValue>>;
  /** The setting a click on the picture pointed at. */
  markedSetting?: string | undefined;
  /** Settings of another resource that decide about this one (the database's network, for its access server). */
  related?: ReactNode;
  onSetting: (setting: string, value: SettingValue) => void;
};

/**
 * What a row of the list opens to: the resource's name in the file and the AWS service it runs on, then every setting
 * it has, grouped, with the rare ones under "More settings". Its name and price are the row itself, which stays in
 * view while the settings scroll under it.
 */
export function ResourceSettings({
  name,
  resource,
  settings,
  price,
  hasNoPrice,
  isLocked,
  setByCode,
  filename,
  pending,
  markedSetting,
  related,
  onSetting
}: ResourceSettingsProps) {
  const folded = settings.filter((setting) => setting.advanced);
  // A setting pointed at from outside is shown even when it is one of the rare ones.
  const [showAdvanced, setShowAdvanced] = useState(false);
  const advancedOpen = showAdvanced || folded.some((setting) => setting.id === markedSetting);
  const advancedId = useId();
  const service = awsServiceOf(resource);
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

  const reasonOf = (setting: ResourceSetting) => setting.disabledReason ?? reasonFor(setting);
  const row = (setting: ResourceSetting, index = 0, inGroup: readonly ResourceSetting[] = []) => (
    <SettingRow
      disabled={isLocked}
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
            {group === 'alerts' && (
              <InfoTip about="alerts" size="small">
                {ALERTS_ABOUT}
              </InfoTip>
            )}
          </h3>
          {inGroup.map(row)}
        </section>
      );
    });

  return (
    <div className="rv-resource">
      {/* What it is called in the file, and what it is on AWS. A type Stacktape does not know says so instead. */}
      {isKnown && (
        <p className="rv-resource-sub" title={service === undefined ? name : `${name} · ${service}`}>
          <code>{name}</code>
          {service !== undefined && <span> · {service}</span>}
        </p>
      )}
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

/** The help mark beside an open resource's price: what the price is made of. */
export function PriceHelp({
  name,
  type,
  settings,
  price
}: {
  name: string;
  type: string;
  settings: readonly ResourceSetting[];
  price: Price | undefined;
}) {
  const lines = costLinesOf(price, name);
  if (lines.length === 0) return null;
  const memory = settings.find((setting) => setting.id === 'memory')?.value;
  return (
    <InfoTip about="this estimate" placement="bottom-end">
      <PriceBreakdown
        amount={price?.resourceFlat?.[name]}
        lines={lines}
        memory={typeof memory === 'number' ? memory : undefined}
        type={type}
        upTo={price?.resourceUpTo?.[name]}
      />
    </InfoTip>
  );
}

/** A resource's icon on a tile of its diagram colour. */
export function ResourceTile({ type }: { type: string }) {
  return (
    <span aria-hidden className="rv-tile" style={{ '--rv-tone': categoryColor(type) } as CSSProperties}>
      <ResourceIcon resourceType={type} size={20} />
    </span>
  );
}
