/**
 * What the workspace says about each resource.
 *
 * One story per resource: its plain name and its price. The bill, the picture, the editor's code lenses and the
 * template read them, and the reveal adds them to the bill in its order. Pure functions over the session state, so the
 * words and the order can be tested without a browser.
 */

import type { WizardState } from '../session';
import { resourceOrder } from '../part-names';
import { billOrder } from '../steps/review-costs';
import { resourceTitle, technologyOf } from '../steps/review-model';

type Resources = Record<string, { type: string; properties: Record<string, unknown> }>;
type Service = NonNullable<WizardState['facts']>['services'][number];
type Evidence = { file: string; line: number; quote: string };

export type ResourceStory = {
  name: string;
  type: string;
  /** "Postgres database", "Next.js site", "FastAPI service": the diagram's name for it too (`resourceTitle`). */
  plainName: string;
  /** `$15/mo`, `Pay per use`, or absent until the price arrives. */
  priceLabel?: string;
};

const squash = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** The scanned service a resource runs, matched loosely: `go-clean-template` became `goCleanTemplate`. */
const serviceFor = (state: WizardState, resourceName: string): Service | undefined =>
  state.facts?.services.find((service) => squash(service.name) === squash(resourceName));

/**
 * "$31/mo (up to $54/mo)" as "$31/mo": a label beside a name has room for the fixed amount only. The scaling maximum
 * is in the resource's price breakdown on Review.
 */
const fixedPriceLabel = (label: string): string => label.replace(/ \(up to [^)]*\)$/, '');

const sameCitation = (left: Evidence | undefined, right: Evidence | undefined) =>
  left !== undefined &&
  right !== undefined &&
  left.file === right.file &&
  left.line === right.line &&
  left.quote === right.quote;

/** The word the cited line should contain: the framework's (`next`), or the dependency's kind (`sqlite`). */
const hintFor = (state: WizardState, service: Service | undefined, citations: readonly Evidence[]) => {
  if (service !== undefined) return service.framework?.toLowerCase().replace(/js$/, '');
  return state.facts?.dependencies.find((dependency) => sameCitation(dependency.evidence[0], citations[0]))?.kind;
};

export const storyOf = (state: WizardState, name: string, resource: Resources[string]): ResourceStory => {
  const service = serviceFor(state, name);
  // The only service there is runs in the app resource, whatever the file calls it: the name Deploy gives it too.
  const services = state.facts?.services ?? [];
  const technology = technologyOf(service ?? (services.length === 1 ? services[0] : undefined));
  const provenance = state.composition?.provenance[name];
  const hint = hintFor(state, service, provenance?.evidence ?? []);
  // A disk added for a SQLite file is named for what it keeps.
  const plainName =
    resource.type === 'efs-filesystem' && hint === 'sqlite' ? 'SQLite data disk' : resourceTitle(resource, technology);
  const raw = state.composition?.price?.byResource[name];
  const priceLabel = raw === undefined ? undefined : raw === 'pay-per-use' ? 'Pay per use' : fixedPriceLabel(raw);
  return { name, type: resource.type, plainName, ...(priceLabel === undefined ? {} : { priceLabel }) };
};

export const storiesOf = (state: WizardState, resources: Resources): Record<string, ResourceStory> =>
  Object.fromEntries(Object.entries(resources).map(([name, resource]) => [name, storyOf(state, name, resource)]));

export type RevealPlan = {
  steps: ResourceStory[];
};

/**
 * The whole reveal, from the state the analysis finished with: each resource in the order the bill lists them, so a
 * line found later joins the list at its end. Undefined when there is nothing to reveal.
 */
export const revealPlan = (state: WizardState): RevealPlan | undefined => {
  const resources = state.composition?.resources ?? {};
  const names = resourceOrder(resources).map(([name]) => name);
  if (names.length === 0) return undefined;
  const flat = state.composition?.price?.resourceFlat;
  const { order } = billOrder(names, (name) => flat?.[name], []);
  return { steps: order.map((name) => storyOf(state, name, resources[name]!)) };
};
