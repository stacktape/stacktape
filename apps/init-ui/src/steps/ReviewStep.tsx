import type { StacktapeConfig } from '@stacktape/config';
import {
  settingsForResource,
  type SettingChange,
  type SettingValue
} from '@stacktape/config-inference/compose/resource-settings';
import { STAGE_SLEEP_DECISION } from '@stacktape/config-inference/compose/stage-sleep';
import { DEPLOYMENT_TOOL_LABELS } from '@stacktape/config-inference/facts/existing-deployment';
import { Spinner } from '@stacktape/ui-react/spinner';
import {
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode
} from 'react';
import { BiErrorCircle } from 'react-icons/bi';
import { Diagram } from '../components/lazy-diagram';
import { consequenceRank, DECISION_COPY, keptDependencyLabel } from '../decisions';
import { resourceOrder } from '../part-names';
import type { LoadEnvironment } from '../secret-drafts';
import type { WizardState } from '../session';
import { fileSleepOf } from '../stage-sleep';
import type { ResourceStory } from '../workspace/resource-story';
import { billOrder, estimateOf, optionPrice } from './review-costs';
import { shortOrigin } from './review-origin';
import { OriginDetails } from './ReviewOrigin';
import {
  exposureOf,
  filenameFor,
  NOT_CREATED_KINDS,
  plainList,
  PUBLIC_DATABASE_ABOUT,
  resourceTitle
} from './review-model';
import {
  ChoicesSection,
  OPENING_MS,
  OtherLines,
  ResourceLine,
  TotalDetails,
  type Choice,
  type ExternalEntry,
  type ResourceEntry
} from './ReviewBill';
import { ReviewSecrets } from './ReviewSecrets';
import { ResourceSettings, SettingRow } from './ReviewSettings';
import './review.css';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;
type Dependency = NonNullable<WizardState['facts']>['dependencies'][number];

/**
 * How far the picture may grow past its own size to fill its frame. A wizard's picture has a handful of resources,
 * and on a large screen it would otherwise sit small in the middle of an empty canvas.
 */
const MAX_FIT_SCALE = 1.5;

const EXTERNAL_LABELS: Readonly<Record<string, string>> = {
  amqp: 'RabbitMQ',
  nats: 'NATS',
  kafka: 'Kafka',
  email: 'Email service'
};

/** The secrets' line among the resources' ones. No resource of a file has a name with spaces in it. */
const SECRETS_LINE = 'the secrets';

/** The choices looked at since the page was loaded. Kept outside the component: Review is left and come back to. */
const LOOKED_AT = new Set<string>();

/** The picture's "public" mark under the pointer, when it is on one. */
const publicBadgeAt = (event: PointerEvent<HTMLDivElement>): Element | null =>
  event.target instanceof Element ? event.target.closest('[data-iso-kind="public-badge"]') : null;

/** What the bill and the picture have open, point at and bring into view, so that each follows the other. */
export type ReviewFocus = {
  /** The resource whose settings are open. */
  selected: string | undefined;
  /** Opens a resource, or closes it when it is the open one. */
  select: (resourceName: string) => void;
  /** The resource under the pointer, on the bill or in the picture. */
  hovered: string | undefined;
  hover: (resourceName: string | undefined) => void;
  /** The setting a click on the picture's "public" mark points at. */
  marked: { resource: string; setting: string } | undefined;
  mark: (setting: { resource: string; setting: string }) => void;
};

/** Every resource with its name and settings, in the order each screen lists them. */
const useEntries = (
  state: WizardState,
  resources: Resources,
  stories: Readonly<Record<string, ResourceStory>>
): ResourceEntry[] => {
  const context = useMemo(() => ({ engineVersions: state.engineVersions ?? {} }), [state.engineVersions]);
  return useMemo(
    () =>
      resourceOrder(resources).map(([name, resource]) => ({
        name,
        resource,
        title: stories[name]?.plainName ?? resourceTitle(resource),
        origin: shortOrigin(state, name, resource),
        settings: settingsForResource(resource, context)
      })),
    [state, resources, stories, context]
  );
};

/** The variables a dependency was found by: "RABBITMQ_URL". */
const variablesOf = (dependency: Dependency | undefined): string[] => [
  ...new Set((dependency?.evidence ?? []).flatMap((entry) => /^([A-Z][A-Z0-9_]*)=/.exec(entry.quote.trim())?.[1] ?? []))
];

/** What the app needs and the deploy doesn't create: what it keeps where it is, and what is bought elsewhere. */
const externalEntries = (state: WizardState): ExternalEntry[] => {
  const dependencies = state.facts?.dependencies ?? [];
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
};

/** Dearest first, as first priced; a setting changed later moves no line. */
const useBill = (entries: readonly ResourceEntry[], price: NonNullable<WizardState['composition']>['price']) => {
  const priced = useRef<readonly string[]>([]);
  return useMemo(() => {
    const bill = billOrder(
      entries.map((entry) => entry.name),
      (name) => price?.resourceFlat?.[name],
      priced.current
    );
    priced.current = bill.priced;
    return bill.order.map((name) => entries.find((entry) => entry.name === name)!);
  }, [entries, price]);
};

/**
 * What scrolls the bill: its own list beside the picture; the page, under its sticky header, where they stack.
 * `rest`: how far under its top a line just opened comes to rest. Where they stack, a line with room under it stays,
 * and the whole picture with it; any other goes to the top, for a picture cut by the header says nothing.
 */
const scrollerOf = (list: HTMLElement) =>
  getComputedStyle(list).overflowY === 'auto'
    ? {
        top: () => list.getBoundingClientRect().top,
        rest: (from: number) => Math.min(from, (list.closest('.ws-left') ?? list).clientHeight * 0.3),
        by: (distance: number) => list.scrollBy({ top: distance, behavior: 'instant' })
      }
    : {
        top: () => document.querySelector('.w-top')?.getBoundingClientRect().bottom ?? 0,
        rest: (from: number) => (from < window.innerHeight * 0.45 ? from : 0),
        by: (distance: number) => window.scrollBy({ top: distance, behavior: 'instant' })
      };

/**
 * Keeps the line that was opened or closed where the reader is looking while lines grow and shrink above and below
 * it: a line opened stays where it was pressed, or comes up when little room is left under it; one opened from the
 * picture comes into view; one closed by the head that stayed at the top of the list comes to rest there.
 */
const useSteadyList = (
  selected: string | undefined,
  list: { current: HTMLElement | null },
  lines: { current: Map<string, HTMLButtonElement> }
) => {
  const previous = useRef(selected);
  useLayoutEffect(() => {
    const was = previous.current;
    previous.current = selected;
    const name = selected ?? was;
    const item = name === undefined || was === selected ? undefined : lines.current.get(name)?.closest('li');
    if (item === undefined || item === null || list.current === null) return;
    const scroller = scrollerOf(list.current);
    const placeOf = () => item.getBoundingClientRect().top - scroller.top();
    const from = placeOf();
    const to = selected === undefined ? Math.max(0, from) : Math.max(0, scroller.rest(from));
    if (selected === undefined && from >= 0) return;
    const started = performance.now();
    let frame = 0;
    const stop = () => cancelAnimationFrame(frame);
    const tick = () => {
      const progress = Math.min(1, (performance.now() - started) / OPENING_MS);
      const eased = 1 - (1 - progress) ** 3;
      scroller.by(placeOf() - (from + (to - from) * eased));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    // The reader's own scrolling wins.
    window.addEventListener('wheel', stop, { passive: true, once: true });
    window.addEventListener('touchmove', stop, { passive: true, once: true });
    return () => {
      stop();
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchmove', stop);
    };
  }, [selected, list, lines]);
};

/** How long a found resource's line takes to come in (`rv-found` in `review.css`). */
const FOUND_MS = 320;

/** The value as it was `ms` ago. */
const useLater = <T,>(value: T, ms: number): T => {
  const [later, setLater] = useState(value);
  useEffect(() => {
    // Never cancelled by the next change: each one shows in its turn.
    setTimeout(() => setLater(value), ms);
  }, [value, ms]);
  return later;
};

/**
 * How far over the list's lower edge what is cut off there fades out, or undefined with nothing more below. That is
 * over the choices' head while it is stuck to the edge.
 */
const useMoreBelow = (list: { current: HTMLElement | null }, parts: number): number | undefined => {
  const [from, setFrom] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = list.current;
    if (element === null) return;
    const measure = () => {
      const isMore = element.scrollHeight - element.clientHeight - element.scrollTop > 1;
      const head = element.querySelector<HTMLElement>('.rv-choices-head[data-check]');
      const isStuck =
        head !== null &&
        getComputedStyle(head).position === 'sticky' &&
        Math.abs(head.getBoundingClientRect().bottom - element.getBoundingClientRect().bottom) < 1;
      setFrom(isMore ? (isStuck ? head.offsetHeight : 0) : undefined);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const part of [element, ...element.querySelectorAll(':scope > *, .rv-choices > *')]) observer.observe(part);
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [list, parts]);
  return from;
};

/**
 * Review's left side: what gets created and what it costs, as one list that reads like a bill. Its total is in the bar
 * under it (`ReviewTotal`).
 *
 * A line per resource (dearest first), what else the price holds, and the choices for this app with what
 * each option changes the price by. The list is also where the setup is changed: a resource's line
 * opens in place to its settings, one at a time, each with AWS's name under the plain one and the price of every
 * option. Every setting writes the file, and the picture beside the list follows.
 *
 * The analysis fills the same list (`scan`): each resource joins it when it is found, over the files being read. When
 * the analysis is over the files give way to the rest of the bill, and the lines stay where they are.
 */
export function ReviewBill({
  state,
  resources,
  stories,
  focus,
  busy,
  isLocked,
  isBroken,
  scan,
  isFound,
  onSetting,
  onDecision,
  onLoadEnvironment
}: {
  state: WizardState;
  /** What the file declares now: the edited text when it parses, the composition otherwise. */
  resources: Resources;
  stories: Readonly<Record<string, ResourceStory>>;
  focus: ReviewFocus;
  busy: string | undefined;
  isLocked: boolean;
  /**
   * The file has a problem: the list still shows the last one that worked. It says so once, dims, and writes nothing
   * into the file until it works again.
   */
  isBroken: boolean;
  /** The files being read, while the analysis runs and while they fade out after it. */
  scan: { status: 'running' | 'leaving'; files: ReactNode } | undefined;
  /** Whether the analysis has come to this resource. */
  isFound: (resourceName: string) => boolean;
  onSetting: (change: SettingChange) => void;
  onDecision: (id: string, value: string) => void;
  onLoadEnvironment: LoadEnvironment;
}) {
  const isScanning = scan?.status === 'running';
  const price =
    state.composition === undefined || state.phase === 'analysing' ? state.draft?.price : state.composition.price;
  const hasNoPrice = state.composition?.priceUnavailable === true;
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

  const entries = useEntries(state, resources, stories);
  const bill = useBill(entries, price).filter((entry) => isFound(entry.name));
  const estimate = useMemo(
    () =>
      estimateOf(
        state,
        entries.map((entry) => entry.name)
      ),
    [state, entries]
  );
  const external = useMemo(() => externalEntries(state), [state]);
  const existing = state.facts?.existingDeployments ?? [];
  const tools = plainList(
    existing.map(({ tool }) => (DEPLOYMENT_TOOL_LABELS as Readonly<Record<string, string>>)[tool] ?? tool)
  );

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

  // ── The choices ──────────────────────────────────────────────────────────────────────────────────────────────────
  // A choice is looked at once its control was used, whichever answer was given: its mark and its count go away.
  const [looked, setLooked] = useState<ReadonlySet<string>>(() => new Set(LOOKED_AT));
  const onLooked = useCallback((id: string) => {
    if (LOOKED_AT.has(id)) return;
    LOOKED_AT.add(id);
    setLooked(new Set(LOOKED_AT));
  }, []);

  // The database's address, the one choice every app with a database has: also in the database's own settings.
  const database = entries.find(
    (entry) =>
      entry.resource.type === 'relational-database' && entry.settings.some((setting) => setting.id === 'access')
  );
  const accessSetting = database?.settings.find((setting) => setting.id === 'access');
  const access =
    database === undefined || accessSetting === undefined
      ? undefined
      : { database, setting: { ...accessSetting, label: 'Database reachable from' } };
  const accessValue =
    access === undefined ? undefined : (pending[access.database.name]?.access ?? access.setting.value);
  const accessReason =
    access === undefined || setByCode[access.database.name]?.includes('access') !== true
      ? undefined
      : `Set by code in ${filename}`;
  // A function moved into the private network loses its way out to public APIs: said where the choice is made.
  const accessNote =
    accessValue === 'private' && state.composition?.gaps.some((gap) => gap.subject.endsWith('.vpc-internet-access'))
      ? "Functions using this database join the private network and can't reach the public internet directly"
      : undefined;

  const decisionsOff =
    lockedReason !== undefined || (busy !== undefined && busy !== 'setting' && busy !== 'config-text');
  const choices: Choice[] = [
    ...(access === undefined || exposureOf(access.database.resource) === undefined
      ? []
      : [
          {
            id: 'database-access',
            label: access.setting.label,
            about: access.setting.about,
            isFlagged: false,
            options: access.setting.options.map((option) => ({
              value: String(option.value),
              label: option.label,
              help: option.disabledReason ?? option.detail,
              price:
                option.value === accessValue
                  ? undefined
                  : optionPrice(price, access.database.name, access.setting, option.value)?.text,
              isDisabled: option.disabledReason !== undefined
            })),
            value: String(accessValue),
            isDisabled:
              lockedReason !== undefined || accessReason !== undefined || access.setting.disabledReason !== undefined,
            note: access.setting.disabledReason ?? accessReason ?? accessNote,
            onChange: (next: string) => {
              const option = access.setting.options.find((candidate) => String(candidate.value) === next);
              if (option !== undefined) changeSetting(access.database.name, 'access', option.value);
            }
          }
        ]),
    // Only what was answered and can be answered differently: a decision whose answer is not among its choices has no
    // control to show it in.
    ...(state.facts?.decisions ?? [])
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
      )
      .map((decision): Choice => {
        const copy = DECISION_COPY[decision.kind]!;
        return {
          id: decision.id,
          label: copy.label(decision.parameters),
          about: copy.detail(decision.parameters, decision.chosen),
          isFlagged: decision.notable && !looked.has(decision.id),
          options: decision.alternatives.map((value) => ({
            value,
            label: copy.option(value, decision.parameters),
            help: copy.consequence?.(value, decision.parameters),
            price:
              decision.kind === STAGE_SLEEP_DECISION && value === 'on' && estimate?.asleepText !== undefined
                ? `${estimate.asleepText}/mo asleep`
                : undefined
          })),
          value: decision.chosen,
          isDisabled: decisionsOff,
          onChange: (next) => onDecision(decision.id, next),
          onUse: decision.notable ? () => onLooked(decision.id) : undefined
        };
      })
  ];

  const list = useRef<HTMLDivElement>(null);
  const showFirstToCheck = () => {
    // The first choice still to look at, lit, with the keyboard on its control.
    const choice = list.current?.querySelector<HTMLElement>('.rv-choice[data-flagged]');
    if (choice === null || choice === undefined) return;
    choice.scrollIntoView({ block: 'center', behavior: 'smooth' });
    choice.removeAttribute('data-marked');
    requestAnimationFrame(() => choice.setAttribute('data-marked', 'true'));
    choice.querySelector<HTMLElement>('input:checked, [role="combobox"]')?.focus({ preventScroll: true });
  };

  const lines = useRef(new Map<string, HTMLButtonElement>());
  const lineRef = useCallback((name: string, element: HTMLButtonElement | null) => {
    if (element === null) lines.current.delete(name);
    else lines.current.set(name, element);
  }, []);
  // One line is open at a time, the secrets' too.
  const [areSecretsOpen, setSecretsOpen] = useState(false);
  if (areSecretsOpen && focus.selected !== undefined) setSecretsOpen(false);
  const toggleSecrets = () => {
    if (focus.selected !== undefined) focus.select(focus.selected);
    setSecretsOpen(!areSecretsOpen);
  };
  useSteadyList(focus.selected ?? (areSecretsOpen ? SECRETS_LINE : undefined), list, lines);

  // The files fade out where they are, though the list over them grows at that moment.
  const files = useRef<HTMLDivElement>(null);
  const filesTop = useRef(0);
  useLayoutEffect(() => {
    if (isScanning && files.current !== null) filesTop.current = files.current.offsetTop;
  });
  // A resource counts once its line is there to be read.
  const shownCount = useLater(bill.length, FOUND_MS);
  const lastFound = bill.at(-1)?.name;
  // The resource being told is in view, however long the list, and so is the last one found. Only the list scrolls: a
  // phone's page stays on the panel over it, which says what is going on.
  useEffect(() => {
    const name = focus.hovered ?? lastFound;
    if (!isScanning || name === undefined) return;
    if (list.current === null || getComputedStyle(list.current).overflowY === 'visible') return;
    lines.current.get(name)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [isScanning, focus.hovered, lastFound, shownCount]);
  const below = useMoreBelow(list, bill.length + choices.length);

  return (
    <div
      className="ws-panel rv rv-bill"
      data-more={below === undefined ? undefined : 'true'}
      data-outdated={isBroken ? 'true' : undefined}
      data-scan={scan?.status}
      style={{ ['--rv-more-from' as string]: `${below ?? 0}px` }}
    >
      {/* The list's name, level with the head of the panel beside it. While the analysis runs it counts what it found;
          the head stays after it, so the lines under it do not move. */}
      <div className="rv-place">
        <span className="rv-place-name">AWS resources</span>
        {isScanning && <span className="rv-place-found">{shownCount === 0 ? 'Scanning…' : `${shownCount} found`}</span>}
      </div>
      {lockedReason !== undefined && !isScanning && (
        <output className="rv-locked">
          <BiErrorCircle aria-hidden size={15} />
          {lockedReason}
        </output>
      )}
      <div className="rv-lines" ref={list}>
        <ul aria-label="Resources" className="rv-items">
          {bill.map((entry) => (
            <ResourceLine
              entry={entry}
              hasNoPrice={hasNoPrice}
              isOpen={entry.name === focus.selected}
              isPointedAt={entry.name === focus.hovered}
              isStatic={isScanning}
              key={entry.name}
              lineRef={lineRef}
              onPointAt={(isPointing) => focus.hover(isPointing ? entry.name : undefined)}
              onToggle={() => focus.select(entry.name)}
              price={price}
            >
              <ResourceSettings
                about={<OriginDetails name={entry.name} resource={entry.resource} state={state} />}
                filename={filename}
                hasNoPrice={hasNoPrice}
                isLocked={lockedReason !== undefined}
                markedSetting={focus.marked?.resource === entry.name ? focus.marked.setting : undefined}
                name={entry.name}
                onSetting={(setting, value) => changeSetting(entry.name, setting, value)}
                pending={pending[entry.name] ?? {}}
                price={price}
                related={
                  // The access server exists because of the database's network: the choice that removes it is here too.
                  entry.resource.type === 'bastion' && access !== undefined ? (
                    <section aria-label="Database" className="rv-group">
                      <h3 className="rv-group-title">Database</h3>
                      <SettingRow
                        disabled={lockedReason !== undefined}
                        hasNoPrice={hasNoPrice}
                        note={accessNote}
                        onChange={(value) => changeSetting(access.database.name, 'access', value)}
                        price={price}
                        reason={accessReason}
                        resourceName={access.database.name}
                        setting={access.setting}
                        value={accessValue ?? access.setting.value}
                      />
                    </section>
                  ) : undefined
                }
                resource={entry.resource}
                setByCode={setByCode[entry.name] ?? []}
                settings={entry.settings}
              />
            </ResourceLine>
          ))}
          {!isScanning && (
            <OtherLines
              estimate={estimate}
              external={external}
              secrets={
                <ReviewSecrets
                  buttonRef={(element) => lineRef(SECRETS_LINE, element)}
                  estimate={estimate}
                  filename={filename}
                  isLocked={lockedReason !== undefined}
                  isOpen={areSecretsOpen}
                  onLoadEnvironment={onLoadEnvironment}
                  onToggle={toggleSecrets}
                  resources={resources}
                  state={state}
                  stories={stories}
                />
              }
              untouched={tools === '' ? undefined : tools}
            />
          )}
        </ul>
        {!isScanning && (
          <ChoicesSection
            choices={choices}
            onCheck={showFirstToCheck}
            toCheck={choices.filter((choice) => choice.isFlagged).length}
          />
        )}
      </div>
      {scan !== undefined && (
        <div className="rv-files" ref={files} style={scan.status === 'leaving' ? { top: filesTop.current } : undefined}>
          {scan.files}
        </div>
      )}
    </div>
  );
}

/** What the total in the bar opens to; nothing while there is no estimate. */
export function ReviewTotal({
  state,
  resources,
  stories
}: {
  state: WizardState;
  resources: Resources;
  stories: Readonly<Record<string, ResourceStory>>;
}) {
  const entries = useEntries(state, resources, stories);
  const external = externalEntries(state);
  const estimate = estimateOf(
    state,
    entries.map((entry) => entry.name)
  );
  if (estimate === undefined) return null;
  return (
    <TotalDetails
      entries={entries}
      estimate={estimate}
      isSleeping={fileSleepOf(state) !== undefined}
      notIncluded={external.length === 0 ? undefined : plainList(external.map((entry) => entry.label))}
      price={state.composition?.price}
    />
  );
}

/**
 * The picture of the same setup: pointing at a node lights its line of the bill and the other way round, and a click
 * on it opens its line. While the analysis runs, a resource is drawn once it is found, where it will stay.
 */
export function ReviewPicture({
  state,
  resources,
  stories,
  focus,
  isFound,
  isBroken
}: {
  state: WizardState;
  resources: Resources;
  stories: Readonly<Record<string, ResourceStory>>;
  focus: ReviewFocus;
  /** Whether the analysis has come to this resource; undefined once it has come to all of them. */
  isFound: ((resourceName: string) => boolean) | undefined;
  /** The file has a problem: the picture is of the last one that worked. */
  isBroken: boolean;
}) {
  const entries = useEntries(state, resources, stories);
  const filename = filenameFor(
    state.configEdit?.typescript === undefined ? 'yaml' : 'typescript',
    state.existingConfig !== undefined
  );
  // One object per file: a new one is a new picture, and the diagram forgets what the pointer was on.
  const config = useMemo(() => ({ resources }) as unknown as StacktapeConfig, [resources]);
  // The picture names each resource the way this page does ("Postgres database"), its key in the file under it.
  const titleKey = JSON.stringify(entries.map((entry) => [entry.name, entry.title]));
  const titles = useMemo(
    () => Object.fromEntries(JSON.parse(titleKey) as Array<[string, string]>) as Record<string, string>,
    [titleKey]
  );

  const progress =
    isFound === undefined
      ? undefined
      : Object.fromEntries(
          Object.keys(resources).map((name) => [name, isFound(name) ? ('ready' as const) : ('hidden' as const)])
        );

  // A click on the "public" mark opens the database at the setting behind it, whatever was open before.
  const badgePress = useRef<string | undefined>(undefined);
  const [badgeTip, setBadgeTip] = useState<{ left: number; top: number } | undefined>(undefined);
  const canvasRef = useRef<HTMLDivElement>(null);
  const selectFromPicture = (name: string) => {
    const onBadge = badgePress.current === name;
    badgePress.current = undefined;
    if (onBadge) focus.mark({ resource: name, setting: 'access' });
    else focus.select(name);
  };

  return (
    <section aria-label="Diagram" className="rv-diagram" data-outdated={isBroken ? 'true' : undefined}>
      <div
        className="rv-diagram-canvas"
        onPointerDownCapture={(event) => {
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
            // The picture stands still, its arrows tell the direction; what the reader points at shows its traffic.
            connectorFlow="pointed-at"
            emptyState={
              <p className="rv-diagram-empty">Your AWS setup appears here as Stacktape reads your project.</p>
            }
            // The bill says what each resource is; the picture only points.
            focusDimming="soft"
            framePadding={16}
            hint=""
            hoveredResource={focus.hovered ?? null}
            // A wizard's picture has a handful of resources: no layer switches, and laid out as compactly as it
            // can be, then grown to fill its frame.
            layerChoices={[]}
            layout="shown-layers"
            maxFitScale={MAX_FIT_SCALE}
            minLabelSize={12}
            onHoverResource={(name) => focus.hover(name ?? undefined)}
            onSelectResource={selectFromPicture}
            resourceProgress={progress}
            resourceTitles={titles}
            // The page scrolls under the pointer; the picture zooms with Ctrl and its own buttons.
            scrollGesture="page"
            // The database access server is drawn reaching the private database it is there for.
            bastionTunnels
            selectedResource={focus.selected ?? null}
            // The ring keeps clear of the names, which are longer here than in Console.
            selectionMark="tile"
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
        <output className="rv-diagram-hint">
          <BiErrorCircle aria-hidden size={14} />
          Showing last valid {filename}
        </output>
      ) : null}
    </section>
  );
}
