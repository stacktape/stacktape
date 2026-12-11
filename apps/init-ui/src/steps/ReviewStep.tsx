import type { StacktapeConfig } from '@stacktape/config';
import {
  settingsForResource,
  type SettingChange,
  type SettingValue
} from '@stacktape/config-inference/compose/resource-settings';
import { DEPLOYMENT_TOOL_LABELS } from '@stacktape/config-inference/facts/existing-deployment';
import { Select, type SelectOption } from '@stacktape/ui-react/select';
import { Spinner } from '@stacktape/ui-react/spinner';
import { Tabs } from '@stacktape/ui-react/tabs';
import { Tooltip } from '@stacktape/ui-react/tooltip';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { BiChevronDown, BiChevronLeft, BiErrorCircle } from 'react-icons/bi';
import { Diagram } from '../components/lazy-diagram';
import { RegionPicker } from '../components/RegionPicker';
import { consequenceRank, DECISION_COPY, keptDependencyLabel } from '../decisions';
import { resourceOrder } from '../part-names';
import type { WizardState } from '../session';
import type { ResourceStory } from '../workspace/resource-story';
import { useMediaQuery } from '../workspace/use-media-query';
import { estimateOf, resourcePrice } from './review-costs';
import {
  awsServiceOf,
  exposureOf,
  isKnownResourceType,
  NOT_CREATED_KINDS,
  plainList,
  PUBLIC_DATABASE_ABOUT,
  resourceTitle
} from './review-model';
import {
  AppCost,
  AppParts,
  OverviewSection,
  PlainSettingRow,
  ResourceCost,
  ResourcePrice,
  ResourceSettings,
  SettingRow,
  type ExternalEntry,
  type ResourceEntry
} from './ReviewSettings';
import './review.css';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;

/** What the panel beside the picture shows about the app, or about the resource picked on the picture. */
export type ReviewTab = 'settings' | 'cost' | 'file' | 'template';

/**
 * How far the picture may grow past its own size to fill its frame. A wizard's picture has a handful of resources,
 * and would otherwise sit small in the middle of an empty canvas; grown without a limit, its names would be the
 * largest text on the page.
 */
const MAX_FIT_SCALE = 1.4;
const MAX_FIT_SCALE_LARGE = 1.7;
const LARGE_SCREEN = '(min-width: 1900px) and (min-height: 1000px)';

const EXTERNAL_LABELS: Readonly<Record<string, string>> = {
  amqp: 'RabbitMQ',
  nats: 'NATS',
  kafka: 'Kafka',
  email: 'Email service'
};

/** The choices looked at since the page was loaded. Kept outside the component: Review is left and come back to. */
const LOOKED_AT = new Set<string>();

/** The region a hand-edited file declares at its top level, when it says one plainly. */
const regionIn = (yaml: string | undefined): string | undefined =>
  yaml === undefined ? undefined : /^region:[ \t]*['"]?([a-z]{2}(?:-[a-z]+)+-\d)['"]?[ \t]*(?:#.*)?$/m.exec(yaml)?.[1];

/** The picture's "public" mark under the pointer, when it is on one. */
const publicBadgeAt = (event: PointerEvent<HTMLDivElement>): Element | null =>
  event.target instanceof Element ? event.target.closest('[data-iso-kind="public-badge"]') : null;

/** How far the pointer may move between its press and its release for that to be a click on the picture. */
const CLICK_PX = 4;

/**
 * What Review knows and does, for the picture on the left and the panel on the right: they are two parts of the page
 * and say the same thing about the same selection. Nothing picked is the whole app.
 */
export const useReview = ({
  state,
  resources,
  stories,
  selected,
  onSelect,
  onTab,
  busy,
  filename,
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
  /** Picks a resource; undefined picks the whole app again. */
  onSelect: (resourceName: string | undefined) => void;
  /** Brings one of the panel's tabs to the front. */
  onTab: (tab: ReviewTab) => void;
  busy: string | undefined;
  filename: string;
  isLocked: boolean;
  /**
   * The file has a problem: the page still shows the last one that worked. It says so once, dims, and writes nothing
   * into the file until it works again.
   */
  isBroken: boolean;
  onSetting: (change: SettingChange) => void;
  onDecision: (id: string, value: string) => void;
  onRegion: (region: string) => void;
}) => {
  /** The resource the pointer is on in the picture: its line in the bill lights up with it. */
  const [hovered, setHovered] = useState<string | undefined>(undefined);
  const price = state.composition?.price;
  const hasNoPrice = state.composition?.priceUnavailable === true;
  const context = useMemo(() => ({ engineVersions: state.engineVersions ?? {} }), [state.engineVersions]);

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

  // One order on every screen: a setting never moves a line.
  const entries: ResourceEntry[] = useMemo(
    () =>
      resourceOrder(resources).map(([name, resource]) => ({
        name,
        resource,
        title: isKnownResourceType(resource.type) ? (stories[name]?.plainName ?? resourceTitle(resource)) : name,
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

  // Choices the analysis itself marked as worth checking: counted on the Settings tab.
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

  // ── The database's address: on the picture, in its settings, among the decisions ─────────────────────────────────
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
  useEffect(() => {
    if (marked !== undefined && marked.resource !== selected) setMarked(undefined);
  }, [marked, selected]);
  const markSetting = (resource: string, setting: string) => {
    setMarked({ resource, setting });
    onSelect(resource);
    onTab('settings');
  };

  // Escape goes back to the app from anywhere on the page.
  const hasSelection = picked !== undefined;
  useEffect(() => {
    if (!hasSelection) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A menu, a dialog or the editor takes its own Escape.
      const at = event.target;
      if (at instanceof Element && at.closest('[aria-expanded="true"], [role="listbox"], [role="dialog"], .ws-file'))
        return;
      // An open help text is what Escape closes; the resource stays.
      if (document.querySelector('.stp-ui-tooltip') !== null) return;
      onSelect(undefined);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [hasSelection, onSelect]);

  return {
    state,
    resources,
    stories,
    busy,
    filename,
    isBroken,
    hovered,
    setHovered,
    price,
    hasNoPrice,
    pending,
    changeSetting,
    entries,
    picked,
    onSelect,
    estimate,
    external,
    looked,
    onLooked,
    notable,
    hasPicked,
    lockedReason,
    setByCode,
    accessRow,
    isDatabaseReachable: database !== undefined && exposureOf(database.resource) !== undefined,
    marked,
    markSetting,
    onDecision,
    onRegion
  };
};

export type Review = ReturnType<typeof useReview>;

/**
 * The picture of what gets created: each resource with its plain name and what it costs a month. A click on one shows
 * it in the panel; a click on the empty canvas shows the whole app again.
 */
export function ReviewDiagram({
  review,
  progress,
  isTouch
}: {
  review: Review;
  /** Nodes still appearing after the reveal. */
  progress: Readonly<Record<string, 'pending' | 'ready'>> | undefined;
  isTouch: boolean;
}) {
  const { entries, estimate, filename, hasNoPrice, hasPicked, isBroken, onSelect, picked, price, resources } = review;
  const isLarge = useMediaQuery(LARGE_SCREEN);
  // One object per file: a new one is a new picture, and the diagram forgets what the pointer was on.
  const config = useMemo(() => ({ resources }) as unknown as StacktapeConfig, [resources]);
  // The picture names each resource the way this page does ("Postgres database").
  const titleKey = JSON.stringify(entries.map((entry) => [entry.name, entry.title]));
  const titles = useMemo(
    () => Object.fromEntries(JSON.parse(titleKey) as Array<[string, string]>) as Record<string, string>,
    [titleKey]
  );
  // Its price goes under its name. Two of a kind ("Function") are told apart by their names in the file.
  const notes = useMemo(() => {
    const all = JSON.parse(titleKey) as Array<[string, string]>;
    return Object.fromEntries(
      all.map(([name, title]) => {
        const own = resourcePrice(price, name);
        const cost = own === undefined ? '' : `${own.text}${own.usage ? ' + usage' : ''}`;
        const isOneOfMany = all.filter(([, other]) => other === title).length > 1;
        return [name, isOneOfMany ? [name, cost].filter((part) => part !== '').join(' · ') : cost];
      })
    );
  }, [titleKey, price]);

  const badgePress = useRef<string | undefined>(undefined);
  const pressedAt = useRef<{ x: number; y: number } | undefined>(undefined);
  const [badgeTip, setBadgeTip] = useState<{ left: number; top: number } | undefined>(undefined);
  const canvasRef = useRef<HTMLDivElement>(null);
  const selectFromPicture = (name: string) => {
    const onBadge = badgePress.current === name;
    badgePress.current = undefined;
    if (onBadge) review.markSetting(name, 'access');
    // The person using the app, and what Stacktape adds by itself, are no resources of the file: they are the app.
    else onSelect(resources[name] === undefined ? undefined : name);
  };

  // Put down with the keyboard, a resource hands it back to its node.
  const lastPicked = useRef(picked?.name);
  useEffect(() => {
    const previous = lastPicked.current;
    lastPicked.current = picked?.name;
    if (previous === undefined || picked !== undefined) return;
    // Only when the way back had the keyboard and went away with it: after a click, focus stays where it is.
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    canvasRef.current
      ?.querySelector<SVGElement>(`[data-iso-kind="node"][data-iso-id="${CSS.escape(previous)}"]`)
      ?.focus({ preventScroll: true });
  }, [picked]);

  return (
    <section aria-label="Diagram" className="ws-panel rv-diagram" data-outdated={isBroken ? 'true' : undefined}>
      <div
        className="rv-diagram-canvas"
        onClick={(event) => {
          const from = pressedAt.current;
          pressedAt.current = undefined;
          // Dragging the picture ends in a click too.
          if (from === undefined || Math.hypot(event.clientX - from.x, event.clientY - from.y) > CLICK_PX) return;
          if (!(event.target instanceof Element) || event.target.closest('[data-iso-kind="node"], button') !== null)
            return;
          onSelect(undefined);
        }}
        onPointerDownCapture={(event) => {
          pressedAt.current = { x: event.clientX, y: event.clientY };
          badgePress.current = publicBadgeAt(event)?.closest('[data-iso-id]')?.getAttribute('data-iso-id') ?? undefined;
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
        role="presentation"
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
            // The panel says what each resource is; the picture only points.
            focusDimming="soft"
            framePadding={24}
            hint=""
            // A wizard's picture has a handful of resources: no layer switches, and laid out as compactly as it can
            // be, then grown to fill its frame.
            layerChoices={[]}
            layout="shown-layers"
            maxFitScale={isLarge ? MAX_FIT_SCALE_LARGE : MAX_FIT_SCALE}
            maxLabelSize={16}
            minLabelSize={12}
            onHoverResource={(name) => review.setHovered(name ?? undefined)}
            onSelectResource={selectFromPicture}
            resourceNotes={notes}
            resourceProgress={progress}
            resourceTitles={titles}
            // The page scrolls under the pointer; the picture zooms with Ctrl and its own buttons.
            scrollGesture="page"
            // The database access server is drawn reaching the private database it is there for.
            bastionTunnels
            selectedResource={picked?.name ?? null}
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
      ) : hasPicked || review.lockedReason !== undefined || (estimate === undefined && !hasNoPrice) ? null : (
        <p className="rv-diagram-hint">{isTouch ? 'Tap a resource to edit' : 'Click a resource to edit'}</p>
      )}
    </section>
  );
}

/**
 * The line at the top of the panel: what everything under it is about. The whole app, or the resource picked on the
 * picture, with its price and, before it, the way back to the app.
 */
export function ReviewScope({ review }: { review: Review }) {
  const { hasNoPrice, onSelect, picked, price, state } = review;
  const service = picked === undefined ? undefined : awsServiceOf(picked.resource);
  // Opened from the picture, the keyboard is at the way back.
  const back = useRef<HTMLButtonElement>(null);
  const pickedName = picked?.name;
  useEffect(() => {
    if (pickedName !== undefined) back.current?.focus({ preventScroll: true });
  }, [pickedName]);
  return (
    <header className="rv-scope" data-resource={picked === undefined ? undefined : 'true'}>
      <div className="rv-scope-name">
        {picked !== undefined && (
          <>
            <button
              aria-label={state.projectName}
              className="rv-back"
              onClick={() => onSelect(undefined)}
              ref={back}
              type="button"
            >
              <BiChevronLeft aria-hidden size={20} />
              <span>{state.projectName}</span>
            </button>
            <span aria-hidden className="rv-scope-slash">
              /
            </span>
          </>
        )}
        <h2>{picked?.title ?? state.projectName}</h2>
      </div>
      {/* A resource's price, next to its name. The app's total is in the bar, next to the button. */}
      {picked !== undefined && isKnownResourceType(picked.resource.type) && (
        <p className="rv-scope-price">
          <ResourcePrice hasNoPrice={hasNoPrice} name={picked.name} price={price} />
        </p>
      )}
      {picked !== undefined && (
        <p className="rv-scope-sub">
          <code>{picked.name}</code>
          {service !== undefined && ` · ${service}`}
        </p>
      )}
    </header>
  );
}

/** The panel under its tabs, while one of the two that are not files is open. */
export function ReviewBody({ review, tab }: { review: Review; tab: 'settings' | 'cost' }) {
  const {
    changeSetting,
    entries,
    estimate,
    external,
    filename,
    hasNoPrice,
    lockedReason,
    marked,
    pending,
    picked,
    price,
    setByCode
  } = review;
  // Another resource, or another tab, starts at its top.
  const body = useRef<HTMLDivElement>(null);
  const shown = `${picked?.name ?? ''} ${tab}`;
  useEffect(() => {
    if (body.current !== null) body.current.scrollTop = 0;
  }, [shown]);
  // Whether something is left to scroll to, which the panel's lower edge then shows.
  const [hasMore, setHasMore] = useState(false);
  useEffect(() => {
    const element = body.current;
    if (element === null) return;
    const measure = () => setHasMore(element.scrollHeight - element.clientHeight - element.scrollTop > 16);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [shown]);
  return (
    <div className="rv-body" id="review-panel" ref={body} role="tabpanel">
      <div className="rv-page" key={shown}>
        {/* Why nothing here can be changed right now, said once. */}
        {tab === 'settings' && lockedReason !== undefined && (
          <output className="rv-locked">
            <BiErrorCircle aria-hidden size={14} />
            {lockedReason}
          </output>
        )}
        {tab === 'cost' ? (
          picked === undefined ? (
            <AppCost
              entries={entries}
              estimate={estimate}
              hasNoPrice={hasNoPrice}
              notIncluded={external.length === 0 ? undefined : plainList(external.map((entry) => entry.label))}
              price={price}
            />
          ) : (
            <ResourceCost entry={picked} hasNoPrice={hasNoPrice} price={price} />
          )
        ) : picked === undefined ? (
          <Overview review={review} />
        ) : (
          <ResourceSettings
            filename={filename}
            hasNoPrice={hasNoPrice}
            isLocked={lockedReason !== undefined}
            markedSetting={marked?.resource === picked.name ? marked.setting : undefined}
            name={picked.name}
            onSetting={(setting, value) => changeSetting(picked.name, setting, value)}
            pending={pending[picked.name] ?? {}}
            price={price}
            related={
              // The access server exists because of the database's network: the choice that removes it is here too.
              picked.resource.type === 'bastion' && review.accessRow !== null ? (
                <section aria-label="Database" className="rv-group">
                  <h3 className="rv-group-title">Database</h3>
                  {review.accessRow}
                </section>
              ) : undefined
            }
            resource={picked.resource}
            setByCode={setByCode[picked.name] ?? []}
            settings={picked.settings}
          />
        )}
      </div>
      <div aria-hidden className="rv-scroll-edge" data-shown={hasMore ? 'true' : undefined}>
        <BiChevronDown size={18} />
      </div>
    </div>
  );
}

/** A choice between a few short options is a segmented control; anything longer is a select. */
function Choice({
  label,
  value,
  options,
  disabled,
  onChange
}: {
  label: string;
  value: string;
  options: Array<{ value: string; label: string; help?: string | undefined }>;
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
      disabled={disabled}
      onValueChange={onChange}
      size="small"
      tabs={options.map((option) => ({
        value: option.value,
        label:
          option.help === undefined ? (
            option.label
          ) : (
            <Tooltip content={option.help} maxWidth={280} placement="top">
              <span>{option.label}</span>
            </Tooltip>
          )
      }))}
      value={value}
      width="fit"
    />
  );
}

/**
 * The whole app at a glance: what gets created and what each part costs, where it runs, and what the analysis decided
 * for it (the database's address, the migrations, how a service is built).
 */
function Overview({ review }: { review: Review }) {
  const { busy, lockedReason, looked, onDecision, onLooked, onRegion, state } = review;
  // "Reachable from", the one decision every app with a database has.
  const accessRow = review.isDatabaseReachable ? review.accessRow : null;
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
    <div className="rv-columns">
      <AppParts
        entries={review.entries}
        estimate={review.estimate}
        external={review.external}
        hasNoPrice={review.hasNoPrice}
        hovered={review.hovered}
        onSelect={review.onSelect}
        price={review.price}
      />
      <div>
        <section aria-label="Project" className="rv-group rv-region">
          <PlainSettingRow
            about="This sets where your app runs on AWS. Prices differ by region, and changing it updates your config file."
            label="Region"
          >
            <RegionPicker
              hideLabel
              isDisabled={lockedReason !== undefined}
              onChange={onRegion}
              // A hand-edited file says its own region; the select shows what the file says.
              value={regionIn(state.configEdit?.yaml) ?? state.region ?? 'eu-west-1'}
              width={260}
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
        </section>
        {(decisions.length > 0 || accessRow !== null) && (
          <OverviewSection count={decisions.length + (accessRow === null ? 0 : 1)} title="Choices for this app">
            {accessRow}
            {decisions.map((decision) => {
              const copy = DECISION_COPY[decision.kind]!;
              const label = copy.label(decision.parameters);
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
                    label={label}
                    onChange={(next) => onDecision(decision.id, next)}
                    options={decision.alternatives.map((value) => ({
                      value,
                      label: copy.option(value, decision.parameters),
                      help: copy.consequence?.(value, decision.parameters)
                    }))}
                    value={decision.chosen}
                  />
                </PlainSettingRow>
              );
            })}
          </OverviewSection>
        )}
      </div>
    </div>
  );
}
