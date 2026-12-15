import { billFor } from '../pricing/fee.ts';
import { cell, slots, type Copy } from './copy.ts';
import type { Cell, ComparePage, FactRow, PathStep, PricedPart, Side } from './types.ts';

/**
 * What a page says beyond its copy: which slots it has, in which order, who is better in a row, and the numbers the
 * charts draw. Every page's copy uses the same slot ids, so a new comparison is one of these and one copy file.
 */
type PageSpec = {
  slug: string;
  published: string;
  modified: string;
  checked: string;
  /** The phrase of each headline that stands on the tape. */
  tapes: Record<'hero' | 'engine' | 'speed' | 'facts' | 'also' | 'app' | 'cost' | 'rivalWins' | 'migrate', string>;
  engine: {
    /** The competitor's steps that are in the customer's account. Stacktape has all but the config there. */
    rivalInAws: EngineStepId[];
    facts: string[];
    dated?: boolean;
  };
  /** The feature table: a group's rows in order, each with who is better, or `null` where neither is. */
  facts: Record<string, Record<string, Side | null>>;
  also: string[];
  /** A competitor without a file has the parts of one environment, and the monthly credit against their price. */
  app: { own: string } & ({ rival: { file: string; code: string } } | { parts: PricedPart[]; credit: number });
  /** The competitor's flat platform fee for the modeled app, and what it adds to the AWS bill, in dollars a month. */
  cost: { fee: number; extraAws: number; notes: string[] };
  rivalWins: string[];
  /** The rows of the table of names. */
  map: string[];
  faq: string[];
  /** Where the facts come from: a link's slot and its address. */
  sources: Record<string, string>;
};

const ENGINE_STEPS = ['config', 'engine', 'state', 'aws'] as const;
type EngineStepId = (typeof ENGINE_STEPS)[number];

/** A month of the modeled app on AWS at each size, from the cost model in the fact sheet. */
const AWS_BILLS = { small: 145.38, medium: 375.16, large: 1679.01 };
const SIZES = ['small', 'medium', 'large'] as const;

/** A rolling ECS deploy: what a competitor without code swap does on a code change. */
const ROLLING: PathStep['task'][] = ['new', 'new', 'old'];

export const comparePage = (copy: Copy, spec: PageSpec): ComparePage => {
  const t = slots(copy);
  const point = (id: string) => ({ title: t(`${id}.title`), line: t(`${id}.line`) });
  const title = (id: string, tape: keyof PageSpec['tapes']) => ({ text: t(id), tape: spec.tapes[tape] });
  const row = (id: string, better: Side | null): FactRow => ({
    label: t(`${id}.label`),
    own: cell(t(`${id}.stacktape`)),
    rival: cell(t(`${id}.rival`)),
    ...(better && { better })
  });
  const step = (id: string) => {
    const slot = `tech.step.${id}`;
    return { label: t(`${slot}.label`), own: point(`${slot}.stacktape`), rival: point(`${slot}.rival`) };
  };
  const total = (id: string): Cell => ({ text: t(id), detail: t(`${id}.split`) });

  const sizes = SIZES.map((size) => ({
    name: t(`cost.table.${size}.label`),
    own: { aws: AWS_BILLS[size], fee: billFor(AWS_BILLS[size]).fee },
    rival: { aws: AWS_BILLS[size] + spec.cost.extraAws, fee: spec.cost.fee }
  }));

  return {
    slug: spec.slug,
    meta: { title: t('meta.title'), description: t('meta.description') },
    published: spec.published,
    modified: spec.modified,
    checked: spec.checked,
    names: { own: t('table.col.stacktape'), rival: t('table.col.rival') },

    hero: {
      title: title('hero.h1', 'hero'),
      lede: t('hero.lede'),
      numbers: [1, 2, 3].map((number) => ({
        value: t(`hero.number.${number}.value`),
        line: t(`hero.number.${number}.line`)
      })),
      disclosure: t('hero.disclosure')
    },

    engine: {
      title: title('tech.title', 'engine'),
      zone: t('tech.zone'),
      steps: ENGINE_STEPS.map((id) =>
        Object.assign(step(id), { inAws: { own: id !== 'config', rival: spec.engine.rivalInAws.includes(id) } })
      ),
      outcome: step('fail'),
      ...(spec.engine.dated && { date: t('tech.date') }),
      facts: spec.engine.facts.map((id) => point(`tech.fact.${id}`)),
      rivalBetter: t('tech.rival.better')
    },

    speed: {
      title: title('speed.title', 'speed'),
      opener: t('speed.opener'),
      unit: t('speed.chart.unit'),
      charts: [
        { title: t('speed.chart.node.title'), app: 'container-node' },
        { title: t('speed.chart.five.title'), app: 'five-services' }
      ],
      ownNote: t('speed.chart.own'),
      measured: t('speed.measured'),
      link: t('speed.link'),
      path: {
        title: t('speed.path.title'),
        own: [1, 2, 3].map((number) => ({ text: t(`speed.path.stacktape.${number}`) })),
        rival: ROLLING.map((task, index) => ({ text: t(`speed.path.rival.${index + 1}`), task }))
      },
      limits: t('speed.limits')
    },

    facts: {
      title: title('table.title', 'facts'),
      groups: Object.entries(spec.facts).map(([group, rows]) => ({
        title: t(`table.group.${group}.title`),
        rows: Object.entries(rows).map(([id, better]) => row(`table.row.${id}`, better))
      })),
      note: t('table.note')
    },

    also: { title: title('also.title', 'also'), items: spec.also.map((id) => point(`also.${id}`)) },

    app: {
      title: title('app.title', 'app'),
      opener: t('app.opener'),
      own: { file: 'stacktape.ts', code: spec.app.own, caption: t('app.config.stacktape.caption') },
      ...('rival' in spec.app
        ? { rival: { ...spec.app.rival, caption: t('app.config.rival.caption') } }
        : {
            parts: {
              name: t('app.config.rival.name'),
              unit: t('app.config.rival.unit'),
              environments: [
                { title: t('app.config.rival.production'), items: spec.app.parts },
                { title: t('app.config.rival.staging'), items: spec.app.parts }
              ],
              sums: [
                { name: t('app.config.rival.credit'), price: -spec.app.credit },
                {
                  name: t('app.config.rival.total'),
                  price: 2 * spec.app.parts.reduce((sum, { price }) => sum + price, 0) - spec.app.credit
                }
              ],
              caption: t('app.config.rival.caption')
            }
          })
    },

    cost: {
      title: title('cost.title', 'cost'),
      opener: t('cost.opener'),
      chart: {
        title: t('cost.chart.y'),
        aws: t('cost.chart.aws'),
        fee: t('cost.chart.fee'),
        takeaway: t('cost.chart.takeaway')
      },
      sizes,
      table: {
        corner: t('cost.table.col.1'),
        rows: SIZES.map((size, index) => {
          const { own, rival } = sizes[index]!;
          return {
            label: t(`cost.table.${size}.label`),
            own: total(`cost.table.${size}.stacktape`),
            rival: total(`cost.table.${size}.rival`),
            better: own.aws + own.fee < rival.aws + rival.fee ? 'own' : 'rival'
          };
        })
      },
      notes: spec.cost.notes.map((id) => t(`cost.note.${id}`)),
      assumptions: { title: t('cost.assumptions.title'), body: t('cost.assumptions.body') }
    },

    rivalWins: {
      title: title('wins.title', 'rivalWins'),
      items: spec.rivalWins.map((id) => t(`wins.item.${id}`))
    },

    migrate: {
      title: title('migrate.title', 'migrate'),
      steps: [1, 2, 3].map((number) => t(`migrate.step.${number}`)),
      map: {
        columns: [1, 2, 3].map((column) => t(`migrate.map.col.${column}`)),
        rows: spec.map.map((id) => ['rival', 'stacktape', 'check'].map((column) => t(`migrate.map.${id}.${column}`)))
      }
    },

    faq: {
      title: t('faq.title'),
      items: spec.faq.map((id) => ({ q: t(`faq.${id}.q`), a: t(`faq.${id}.a`) }))
    },

    sources: {
      title: t('sources.title'),
      links: Object.entries(spec.sources).map(([id, href]) => ({ label: t(`sources.link.${id}`), href }))
    }
  };
};
