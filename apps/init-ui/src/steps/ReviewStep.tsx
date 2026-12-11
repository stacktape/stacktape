import type { StacktapeConfig } from '@stacktape/config';
import {
  settingsForResource,
  type SettingChange,
  type SettingValue
} from '@stacktape/config-inference/compose/resource-settings';
import { STAGE_SLEEP_DECISION } from '@stacktape/config-inference/compose/stage-sleep';
import { DEPLOYMENT_TOOL_LABELS } from '@stacktape/config-inference/facts/existing-deployment';
import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { Spinner } from '@stacktape/ui-react/spinner';
import { Tabs } from '@stacktape/ui-react/tabs';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { BiErrorCircle } from 'react-icons/bi';
import { Diagram } from '../components/lazy-diagram';
import { RegionPicker } from '../components/RegionPicker';
import { consequenceRank, DECISION_COPY, keptDependencyLabel } from '../decisions';
import { resourceOrder } from '../part-names';
import type { WizardState } from '../session';
import { fileSleepOf } from '../stage-sleep';
import type { ResourceStory } from '../workspace/resource-story';
import { useMediaQuery } from '../workspace/use-media-query';
import { estimateOf, type Estimate } from './review-costs';
import {
  exposureOf,
  filenameFor,
  NOT_CREATED_KINDS,
  plainList,
  PUBLIC_DATABASE_ABOUT,
  resourceTitle
} from './review-model';
import {
  CostCard,
  OverviewSection,
  PlainSettingRow,
  ResourcePanel,
  ResourceRows,
  SettingRow,
  type ExternalEntry,
  type ResourceEntry
} from './ReviewSettings';
import './review.css';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;

/** Three columns need this much room; below it the settings go under the picture. */
const THREE_COLUMNS = '(min-width: 1360px)';

/**
 * How far the picture may grow past its own size to fill its frame. A wizard's picture has a handful of resources,
 * and on a large screen it would otherwise sit small in the middle of an empty canvas.
 */
const MAX_FIT_SCALE = 1.7;

const EXTERNAL_LABELS: Readonly<Record<string, string>> = {
  amqp: 'RabbitMQ',
  nats: 'NATS',
  kafka: 'Kafka',
  email: 'Email service'
};

const DECISIONS_ID = 'review-decisions';

/** The choices looked at since the page was loaded. Kept outside the component: Review is left and come back to. */
const LOOKED_AT = new Set<string>();

/** The region a hand-edited file declares at its top level, when it says one plainly. */
const regionIn = (yaml: string | undefined): string | undefined =>
  yaml === undefined ? undefined : /^region:[ \t]*['"]?([a-z]{2}(?:-[a-z]+)+-\d)['"]?[ \t]*(?:#.*)?$/m.exec(yaml)?.[1];

/** The picture's "public" mark under the pointer, when it is on one. */
const publicBadgeAt = (event: PointerEvent<HTMLDivElement>): Element | null =>
  event.target instanceof Element ? event.target.closest('[data-iso-kind="public-badge"]') : null;

/**
 * Review, the left side of the workspace: the picture of what gets created, a row per resource, and what each is set
 * to and costs.
 *
 * Nothing is picked: the picture, the rows (each opens its resource's settings), the monthly estimate and the
 * project's own settings. A resource picked on the picture or in the list: its settings, grouped, each with AWS's name
 * under the plain one and the price of every option. Every setting writes the file, and the editor shows the lines it
 * changed. A wide screen keeps the rows under the picture and the settings beside them; a narrower one is one column,
 * in that order.
 */
export function ReviewPane({
  state,
  resources,
  stories,
  selected,
  onSelect,
  progress,
  busy,
  isLocked,
  isBroken,
  onSetting,
  onDecision,
  onRegion
}: {
  state: WizardState;
  /** What the file declares now: the edited text when it parses, the composition otherwise. */
  resources: Resources;
  stories: Readonly<Record<string, ResourceStory>>;
  selected: string | undefined;
  /** Picks a resource, or puts it down when it is already picked. */
  onSelect: (resourceName: string) => void;
  /** Nodes still appearing after the reveal. */
  progress: Readonly<Record<string, 'pending' | 'ready'>> | undefined;
  busy: string | undefined;
  isLocked: boolean;
  /**
   * The file has a problem: this side still shows the last one that worked. It says so once, dims, and writes nothing
   * into the file until it works again.
   */
  isBroken: boolean;
  onSetting: (change: SettingChange) => void;
  onDecision: (id: string, value: string) => void;
  onRegion: (region: string) => void;
}) {
  const threeColumns = useMediaQuery(THREE_COLUMNS);
  // A phone-width screen is read with a finger even where the browser reports a mouse.
  const isTouch = useMediaQuery('(hover: none), (max-width: 760px)');
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  const price = state.composition?.price;
  const hasNoPrice = state.composition?.priceUnavailable === true;
  const context = useMemo(() => ({ engineVersions: state.engineVersions ?? {} }), [state.engineVersions]);
  const filename = filenameFor(
    state.configEdit?.typescript === undefined ? 'yaml' : 'typescript',
    state.existingConfig !== undefined
  );

  // A value just picked shows at once; the file the CLI sends back says it for real a moment later (or not, refused).
  // A change that was refused, or never arrived, leaves the control on what the file says.
  const [pending, setPending] = useState<Record<string, Record<string, SettingValue>>>({});
  useEffect(() => {
    if (busy === undefined) setPending({});
  }, [state, busy]);
  const changeSetting = (resource: string, setting: string, value: SettingValue) => {
    setPending((current) => ({ ...current, [resource]: { ...current[resource], [setting]: value } }));
    onSetting({ resource, setting, value });
  };

  // One order on every screen: a setting never moves a row.
  const entries: ResourceEntry[] = useMemo(
    () =>
      resourceOrder(resources).map(([name, resource]) => ({
        name,
        resource,
        title: stories[name]?.plainName ?? resourceTitle(resource),
        settings: settingsForResource(resource, context)
      })),
    [resources, stories, context]
  );
  const picked = selected === undefined ? undefined : entries.find((entry) => entry.name === selected);
  const estimate = useMemo(
    () =>
      estimateOf(
        state,
        entries.map((entry) => entry.name)
      ),
    [state, entries]
  );
  const external: ExternalEntry[] = useMemo(() => {
    const dependencies = state.facts?.dependencies ?? [];
    const variablesOf = (dependency: (typeof dependencies)[number] | undefined): string[] => [
      ...new Set(
        (dependency?.evidence ?? []).flatMap((entry) => /^([A-Z][A-Z0-9_]*)=/.exec(entry.quote.trim())?.[1] ?? [])
      )
    ];
    // What the app keeps where it is (its Neon database, say) is part of the app, and no part of this deploy.
    const kept = (state.facts?.decisions ?? []).flatMap((decision): ExternalEntry[] => {
      const label = keptDependencyLabel(decision);
      if (label === undefined) return [];
      return [
        {
          name: `kept:${decision.id}`,
          label,
          variables: variablesOf(dependencies.find((entry) => entry.name === decision.parameters.dependencyName)),
          about: DECISION_COPY[decision.kind]?.detail(decision.parameters, decision.chosen)
        }
      ];
    });
    const notCreated = dependencies
      .filter((dependency) => NOT_CREATED_KINDS.has(dependency.kind))
      .map((dependency) => ({
        name: dependency.name,
        label: EXTERNAL_LABELS[dependency.kind] ?? dependency.name,
        variables: variablesOf(dependency),
        about: state.composition?.gaps.find((entry) => entry.subject === dependency.name)?.message
      }));
    return [...kept, ...notCreated];
  }, [state.facts?.dependencies, state.facts?.decisions, state.composition?.gaps]);

  // Choices the analysis itself marked as worth checking: counted beside the rows, which are read first.
  // A choice is looked at once its control was used, whichever answer was given: its mark and its count go away.
  const [looked, setLooked] = useState<ReadonlySet<string>>(() => new Set(LOOKED_AT));
  const onLooked = useCallback((id: string) => {
    if (LOOKED_AT.has(id)) return;
    LOOKED_AT.add(id);
    setLooked(new Set(LOOKED_AT));
  }, []);
  const notable = (state.facts?.decisions ?? []).filter(
    (decision) =>
      decision.notable &&
      !looked.has(decision.id) &&
      DECISION_COPY[decision.kind] !== undefined &&
      decision.alternatives.length > 1 &&
      decision.alternatives.includes(decision.chosen)
  ).length;
  const openDecisions = () => {
    if (selected !== undefined) onSelect(selected);
    // After the overview is back on screen: the first choice still to look at, lit, with the keyboard on its control.
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`#${DECISIONS_ID} .rv-setting[data-flagged]`);
      if (row === null) return;
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.removeAttribute('data-marked');
      requestAnimationFrame(() => row.setAttribute('data-marked', 'true'));
      row
        .querySelector<HTMLElement>('.rv-setting-control [aria-selected="true"], .rv-setting-control input')
        ?.focus({ preventScroll: true });
    });
  };
  // The picture says once how it is used; after the first resource was opened it has been said.
  const [hasPicked, setHasPicked] = useState(false);
  if (selected !== undefined && !hasPicked) setHasPicked(true);

  // Review is read-only for three different reasons, and says which one it is.
  const deployStatus = state.deployment?.status;
  const lockedReason = isLocked
    ? deployStatus === 'succeeded'
      ? 'Read-only because this stack is deployed'
      : deployStatus === 'running' || deployStatus === 'repairing'
        ? 'Read-only while the deploy is running'
        : 'Read-only because stacktape init disconnected'
    : isBroken
      ? `Fix ${filename} to edit`
      : undefined;
  const setByCode = state.configEdit?.lockedSettings ?? {};

  // ── The database's address: on its row, on the picture, in its settings, among the decisions ─────────────────────
  const database = entries.find(
    (entry) =>
      entry.resource.type === 'relational-database' && entry.settings.some((setting) => setting.id === 'access')
  );
  const access = database?.settings.find((setting) => setting.id === 'access');
  // A function moved into the private network loses its way out to public APIs: said where the choice is made.
  const privateNetworkGap = state.composition?.gaps.find((gap) => gap.subject.endsWith('.vpc-internet-access'));
  const accessRow =
    database === undefined || access === undefined ? null : (
      <SettingRow
        disabled={lockedReason !== undefined}
        hasNoPrice={hasNoPrice}
        note={
          (pending[database.name]?.access ?? access.value) === 'private' && privateNetworkGap !== undefined
            ? "Functions using this database join the private network and can't reach the public internet directly"
            : undefined
        }
        onChange={(value) => changeSetting(database.name, 'access', value)}
        price={price}
        reason={setByCode[database.name]?.includes('access') === true ? `Set by code in ${filename}` : undefined}
        resourceName={database.name}
        setting={{ ...access, label: 'Database reachable from' }}
        value={pending[database.name]?.access ?? access.value}
      />
    );

  // A click on the picture's "public" mark opens the database at the setting behind it, whatever was open before.
  const [marked, setMarked] = useState<{ resource: string; setting: string } | undefined>(undefined);
  const badgePress = useRef<string | undefined>(undefined);
  const [badgeTip, setBadgeTip] = useState<{ left: number; top: number } | undefined>(undefined);
  const canvasRef = useRef<HTMLDivElement>(null);
  const selectFromPicture = (name: string) => {
    const onBadge = badgePress.current === name;
    badgePress.current = undefined;
    if (onBadge) {
      setMarked({ resource: name, setting: 'access' });
      if (selected !== name) onSelect(name);
      return;
    }
    onSelect(name);
  };
  useEffect(() => {
    if (marked !== undefined && marked.resource !== selected) setMarked(undefined);
  }, [marked, selected]);

  // ── The keyboard: a resource's panel hands it back to the row it was opened from ─────────────────────────────────
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const rowRef = useCallback((name: string, element: HTMLButtonElement | null) => {
    if (element === null) rows.current.delete(name);
    else rows.current.set(name, element);
  }, []);
  const inspectorRef = useRef<HTMLElement>(null);
  const lastSelected = useRef(selected);
  useEffect(() => {
    const previous = lastSelected.current;
    lastSelected.current = selected;
    if (previous === undefined || selected !== undefined) return;
    // Only when the panel had the keyboard: closed from the picture with a pointer, focus stays where it is.
    const active = document.activeElement;
    if (active === null || active === document.body || inspectorRef.current?.contains(active) === true) {
      rows.current.get(previous)?.focus({ preventScroll: true });
    }
  }, [selected]);

  // A resource opened, or put down, starts at its top: beside the picture the panel scrolls itself; under it, the page
  // brings the panel's top into view when the row that opened it was further down.
  const besidePicture = useRef(threeColumns);
  besidePicture.current = threeColumns;
  const shownName = picked?.name;
  const firstShown = useRef(true);
  useEffect(() => {
    if (firstShown.current) {
      firstShown.current = false;
      return;
    }
    const inspector = inspectorRef.current;
    if (inspector === null) return;
    if (besidePicture.current) {
      inspector.scrollTop = 0;
      return;
    }
    // The panel's top is hidden under the sticky header, or above the top of the pane that scrolls it.
    const visibleTop = Math.max(
      document.querySelector('.w-top')?.getBoundingClientRect().bottom ?? 0,
      inspector.closest('.ws-left')?.getBoundingClientRect().top ?? 0
    );
    const top = inspector.getBoundingClientRect().top;
    if (top < visibleTop || top > window.innerHeight * 0.45) {
      inspector.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, [shownName]);

  // One object per file: a new one is a new picture, and the diagram forgets what the pointer was on.
  const config = useMemo(() => ({ resources }) as unknown as StacktapeConfig, [resources]);
  // The picture names each resource the way this page does ("Postgres database"), its key in the file under it.
  const titleKey = JSON.stringify(entries.map((entry) => [entry.name, entry.title]));
  const titles = useMemo(
    () => Object.fromEntries(JSON.parse(titleKey) as Array<[string, string]>) as Record<string, string>,
    [titleKey]
  );

  const list = (
    <ResourceRows
      attention={notable === 0 ? undefined : { count: notable, onOpen: openDecisions }}
      // Said once, beside the list's name, where it covers nothing; gone after the first resource was opened.
      hint={hasPicked || isBroken ? undefined : isTouch ? 'Tap a resource to edit' : 'Click a resource to edit'}
      entries={entries}
      estimate={estimate}
      external={external}
      hasNoPrice={hasNoPrice}
      hovered={hovered}
      onSelect={(name) => {
        if (name !== selected) onSelect(name);
      }}
      price={price}
      rowRef={rowRef}
      selected={picked?.name}
    />
  );

  return (
    <div className="rv ws-review" data-columns={threeColumns ? '3' : '2'} data-outdated={isBroken ? 'true' : undefined}>
      <div className="rv-main">
        <div className="rv-side">
          <section aria-label="Diagram" className="ws-panel rv-diagram">
            <div
              className="rv-diagram-canvas"
              onPointerDownCapture={(event) => {
                badgePress.current =
                  publicBadgeAt(event)?.closest('[data-iso-id]')?.getAttribute('data-iso-id') ?? undefined;
              }}
              onPointerLeave={() => setBadgeTip(undefined)}
              onPointerMove={(event) => {
                const badge = publicBadgeAt(event);
                const canvas = canvasRef.current;
                if (badge === null || canvas === null) {
                  if (badgeTip !== undefined) setBadgeTip(undefined);
                  return;
                }
                if (badgeTip !== undefined) return;
                const box = badge.getBoundingClientRect();
                const frame = canvas.getBoundingClientRect();
                setBadgeTip({ left: box.left + box.width / 2 - frame.left, top: box.bottom - frame.top + 8 });
              }}
              ref={canvasRef}
            >
              <Suspense
                fallback={
                  <div className="flex h-full items-center justify-center">
                    <Spinner />
                  </div>
                }
              >
                <Diagram
                  ariaLabel={'Diagram of the proposed AWS resources'}
                  config={config}
                  // The rows and the settings say what each resource is; the picture only points.
                  focusDimming="soft"
                  framePadding={16}
                  hint=""
                  // A wizard's picture has a handful of resources: no layer switches, and laid out as compactly as it
                  // can be, then grown to fill its frame.
                  layerChoices={[]}
                  layout="shown-layers"
                  maxFitScale={MAX_FIT_SCALE}
                  minLabelSize={12}
                  onHoverResource={(name) => setHovered(name ?? undefined)}
                  onSelectResource={selectFromPicture}
                  resourceProgress={progress}
                  resourceTitles={titles}
                  // The page scrolls under the pointer; the picture zooms with Ctrl and its own buttons.
                  scrollGesture="page"
                  // The database access server is drawn reaching the private database it is there for.
                  bastionTunnels
                  selectedResource={selected ?? null}
                  style={{ width: '100%', height: '100%' }}
                  volumeMounts
                />
              </Suspense>
              {badgeTip !== undefined && (
                <p className="rv-badge-tip" role="tooltip" style={{ left: badgeTip.left, top: badgeTip.top }}>
                  {PUBLIC_DATABASE_ABOUT}
                </p>
              )}
            </div>
            {isBroken ? (
              <output className="rv-diagram-hint rv-diagram-hint--outdated">
                <BiErrorCircle aria-hidden size={14} />
                Showing last valid {filename}
              </output>
            ) : null}
          </section>
          {threeColumns && <div className="ws-panel rv-list-panel">{list}</div>}
        </div>
        <aside
          aria-label={picked === undefined ? 'Overview' : `${picked.title} settings`}
          className="ws-panel rv-inspector"
          ref={inspectorRef}
        >
          {picked !== undefined ? (
            <ResourcePanel
              backLabel={threeColumns ? 'Overview' : 'All resources'}
              filename={filename}
              hasNoPrice={hasNoPrice}
              key={picked.name}
              lockedReason={lockedReason}
              markedSetting={marked?.resource === picked.name ? marked.setting : undefined}
              name={picked.name}
              onBack={() => onSelect(picked.name)}
              onSetting={(setting, value) => changeSetting(picked.name, setting, value)}
              pending={pending[picked.name] ?? {}}
              price={price}
              related={
                // The access server exists because of the database's network: the choice that removes it is here too.
                picked.resource.type === 'bastion' && accessRow !== null ? (
                  <section aria-label="Database" className="rv-group">
                    <h3 className="rv-group-title">Database</h3>
                    {accessRow}
                  </section>
                ) : undefined
              }
              resource={picked.resource}
              setByCode={setByCode[picked.name] ?? []}
              settings={picked.settings}
              story={stories[picked.name]}
            />
          ) : (
            <div className="rv-overview">
              {!threeColumns && list}
              <CostCard
                entries={entries}
                estimate={estimate}
                hasNoPrice={hasNoPrice}
                isSleeping={fileSleepOf(state) !== undefined}
                notIncluded={external.length === 0 ? undefined : plainList(external.map((entry) => entry.label))}
                price={price}
              />
              <ProjectSettings
                accessRow={database !== undefined && exposureOf(database.resource) !== undefined ? accessRow : null}
                busy={busy}
                estimate={estimate}
                lockedReason={lockedReason}
                looked={looked}
                onDecision={onDecision}
                onLooked={onLooked}
                onRegion={onRegion}
                state={state}
              />
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

/** A choice between a few short options is a segmented control; anything longer is a select. */
function Choice({
  label,
  value,
  options,
  isPriced,
  disabled,
  onChange
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string; help?: string | undefined; price?: string | undefined }>;
  /** An option says its price under its name, or will once there is an estimate. */
  isPriced: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  // Side by side only while every option can be read whole in the narrowest panel; a select otherwise.
  const letters = options.reduce((sum, option) => sum + option.label.length, 0);
  if (options.length > 3 || letters > 42 || options.some((option) => option.label.length > 24)) {
    const choices: Array<SelectOption<string>> = options.map((option) => ({
      value: option.value,
      label: option.label
    }));
    return (
      <Select
        disabled={disabled}
        hideLabel
        label={label}
        name={label}
        onChange={(picked) => {
          if (picked !== null && !Array.isArray(picked)) onChange((picked as SelectOption<string>).value);
        }}
        options={choices}
        reserveMessageSpace={false}
        value={choices.find((choice) => choice.value === value) ?? null}
        width="100%"
      />
    );
  }
  return (
    <Tabs
      appearance="segmented"
      ariaLabel={label}
      className={isPriced ? 'rv-segmented rv-segmented--priced' : ''}
      disabled={disabled}
      onValueChange={onChange}
      size="small"
      tabs={options.map((option) => {
        const text = isPriced ? (
          <span className="rv-option">
            <span>{option.label}</span>
            {option.price !== undefined && <span className="rv-option-price">{option.price}</span>}
          </span>
        ) : (
          option.label
        );
        return {
          value: option.value,
          label:
            option.help === undefined ? (
              text
            ) : (
              <Tooltip content={option.help} maxWidth={280} placement="top">
                <span>{text}</span>
              </Tooltip>
            )
        };
      })}
      value={value}
      width="fit"
    />
  );
}

/**
 * The project's own settings: where it runs, and what the analysis decided for this app (the database's address, the
 * migrations, how a service is built).
 */
function ProjectSettings({
  state,
  busy,
  lockedReason,
  accessRow,
  estimate,
  looked,
  onDecision,
  onLooked,
  onRegion
}: {
  state: WizardState;
  busy: string | undefined;
  lockedReason: string | undefined;
  /** The database's "Reachable from", the one decision every app with a database has. */
  accessRow: ReactNode;
  estimate: Estimate | undefined;
  /** The choices whose control was used: they are no longer marked to check. */
  looked: ReadonlySet<string>;
  onDecision: (id: string, value: string) => void;
  onLooked: (id: string) => void;
  onRegion: (region: string) => void;
}) {
  // Only what was answered and can be answered differently: a decision whose answer is not among its choices has no
  // control to show it in.
  const decisions = (state.facts?.decisions ?? [])
    .filter(
      (decision) =>
        DECISION_COPY[decision.kind] !== undefined &&
        decision.alternatives.length > 1 &&
        decision.alternatives.includes(decision.chosen)
    )
    // The ones worth checking first; within each half, what changes the list of resources before how one is built.
    .toSorted(
      (left, right) =>
        Number(right.notable) - Number(left.notable) || consequenceRank(left.kind) - consequenceRank(right.kind)
    );
  const decisionsOff =
    lockedReason !== undefined || (busy !== undefined && busy !== 'setting' && busy !== 'config-text');
  const existing = state.facts?.existingDeployments ?? [];
  const tools = plainList(
    existing.map(({ tool }) => (DEPLOYMENT_TOOL_LABELS as Readonly<Record<string, string>>)[tool] ?? tool)
  );
  return (
    <>
      <OverviewSection title="Project">
        {lockedReason !== undefined && (
          <output className="rv-group-note rv-locked">
            <BiErrorCircle aria-hidden size={14} />
            {lockedReason}
          </output>
        )}
        <PlainSettingRow
          about="This sets where your app runs on AWS. Prices differ by region, and changing it updates your config file."
          label="Region"
          wide
        >
          <RegionPicker
            hideLabel
            isDisabled={lockedReason !== undefined}
            onChange={onRegion}
            // A hand-edited file says its own region; the select shows what the file says.
            value={regionIn(state.configEdit?.yaml) ?? state.region ?? 'eu-west-1'}
            width="100%"
          />
        </PlainSettingRow>
        {existing.length > 0 && (
          <PlainSettingRow
            about={`Stacktape deploys a separate copy on AWS. It won't change anything managed by ${tools}.`}
            label={`Config for ${tools}`}
          >
            <span className="rv-plain-value">Untouched</span>
          </PlainSettingRow>
        )}
      </OverviewSection>
      {(decisions.length > 0 || accessRow !== null) && (
        <OverviewSection
          count={decisions.length + (accessRow === null ? 0 : 1)}
          id={DECISIONS_ID}
          title="Choices for this app"
        >
          {accessRow}
          {decisions.map((decision) => {
            const copy = DECISION_COPY[decision.kind]!;
            const label = copy.label(decision.parameters);
            const isSleep = decision.kind === STAGE_SLEEP_DECISION;
            return (
              <PlainSettingRow
                about={copy.detail(decision.parameters, decision.chosen)}
                flag={decision.notable && !looked.has(decision.id) ? 'Check' : undefined}
                key={decision.id}
                label={label}
                onUse={decision.notable ? () => onLooked(decision.id) : undefined}
                // Every choice has its name on a line of its own and its control under it, at the same edge.
                wide
              >
                <Choice
                  disabled={decisionsOff}
                  isPriced={isSleep}
                  label={label}
                  onChange={(next) => onDecision(decision.id, next)}
                  options={decision.alternatives.map((value) => ({
                    value,
                    label: copy.option(value, decision.parameters),
                    help: copy.consequence?.(value, decision.parameters),
                    price:
                      isSleep && value === 'on' && estimate?.asleepText !== undefined
                        ? `${estimate.asleepText}/mo asleep`
                        : undefined
                  }))}
                  value={decision.chosen}
                />
              </PlainSettingRow>
            );
          })}
        </OverviewSection>
      )}
    </>
  );
}
