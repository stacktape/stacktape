/**
 * What one comparison page is made of: Stacktape against one competitor. A page is a data file in `compare/data` that
 * fills this shape; the dynamic page `pages/compare/[slug].astro` renders any of them. A part that a page leaves out is
 * not drawn.
 *
 * In a line of copy, what stands between backticks is code.
 */

/** A headline with one phrase on the teal tape. `tape` must be a part of `text`; without it the headline is plain. */
export type Title = { text: string; tape?: string };

/** A short name with one line about it. */
export type Point = { title: string; line: string };

export type Cell = {
  text: string;
  /** A drawn check or cross before the text, where the answer is yes or no. Without text the mark is the whole value. */
  mark?: 'yes' | 'no';
  /** A second, quiet line under the value. */
  detail?: string;
};

export type Side = 'own' | 'rival';

/** A row of a table that compares the two products. */
export type FactRow = {
  label: string;
  own: Cell;
  rival: Cell;
  /** The better one in this row. A row that depends on the buyer, or is a plain fact, names none. */
  better?: Side;
};

/** A month's bill on one platform. */
export type Bill = { aws: number; fee: number };

/** One size of the modeled app, with its bill on both platforms. */
export type Size = { name: string; own: Bill; rival: Bill };

/** A config file shown whole, with a line on what it holds. */
export type ConfigFile = { file: string; code: string; caption: string };

/** A line of a competitor's price list, in dollars a month. */
export type PricedPart = { name: string; price: number };

/** One step from a config to what runs on AWS, on both platforms. `inAws` says which of the two boxes is in the account. */
export type EngineStep = { label: string; own: Point; rival: Point; inAws: Record<Side, boolean> };

/** What happens to a container in one step. `task` draws an outline around the steps in a new task and in the old ones. */
export type PathStep = { text: string; task?: 'new' | 'old' };

export type ComparePage = {
  slug: string;
  meta: { title: string; description: string };
  /** ISO dates for the page's structured data. */
  published: string;
  modified: string;
  /** The day the prices were checked, as the page prints it. */
  checked: string;
  /** The names over the columns of every table. */
  names: Record<Side, string>;

  hero: {
    title: Title;
    lede: string;
    numbers: { value: string; line: string }[];
    disclosure: string;
  };

  /** The underlying technology: from the file a developer writes to the resources, and what a failure leaves behind. */
  engine?: {
    title: Title;
    /** The name of the area behind the boxes that are in the customer's account. */
    zone: string;
    steps: EngineStep[];
    outcome: Omit<EngineStep, 'inAws'>;
    /** When the competitor described its engine, where that was long ago. */
    date?: string;
    facts: Point[];
    rivalBetter: string;
  };

  /** Measured deploys. The seconds are never copy: `app` names the benchmark's app, and the page reads them from there. */
  speed?: {
    title: Title;
    opener: string;
    unit: string;
    charts: { title: string; app: string }[];
    /** The condition Stacktape's time was measured under. */
    ownNote: string;
    measured: string;
    link: string;
    path: { title: string; own: PathStep[]; rival: PathStep[] };
    limits: string;
  };

  facts: { title: Title; groups: { title: string; rows: FactRow[] }[]; note?: string };

  /** What else Stacktape has, without a word on the competitor. */
  also?: { title: Title; items: Point[] };

  /** The same app on both platforms. */
  app?: {
    title: Title;
    opener: string;
    own: ConfigFile;
    rival?: ConfigFile;
    /** A competitor that is set up from priced parts instead of a file. */
    parts?: {
      name: string;
      unit: string;
      environments: { title: string; items: PricedPart[] }[];
      /** What the parts add up to, after any credit. */
      sums: PricedPart[];
      caption: string;
    };
  };

  cost: {
    title: Title;
    opener: string;
    chart: { title: string; aws: string; fee: string; takeaway: string };
    sizes: Size[];
    table: { corner: string; rows: FactRow[] };
    notes: string[];
    assumptions: { title: string; body: string };
  };

  /** When the competitor is the better choice. */
  rivalWins: { title: Title; items: string[] };

  migrate: {
    title: Title;
    steps: string[];
    /** The names of the same thing: the competitor's, Stacktape's, then what to check. */
    map: { columns: string[]; rows: string[][] };
  };

  faq: { title: string; items: { q: string; a: string }[] };

  sources: { title: string; links: { label: string; href: string }[] };
};
