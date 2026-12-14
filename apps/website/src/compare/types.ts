/**
 * What one comparison page is made of. A page is a data file in `compare/data` that fills this shape; the dynamic page
 * `pages/compare/[slug].astro` renders any of them. A part that a page leaves out is not drawn.
 *
 * In a line of copy, what stands between backticks is code.
 */

/** A headline with one phrase on the teal tape. `tape` must be a part of `text`; without it the headline is plain. */
export type Title = { text: string; tape?: string };

export type Cell = string;

export type FactRow = {
  label: string;
  own: Cell;
  rival: Cell;
  /** Which side is better in this row. Rows that depend on the buyer, or are plain facts, carry no mark. */
  better?: 'own' | 'rival';
};

export type Size = {
  name: string;
  /** The month's AWS bill, the same on both platforms. */
  aws: number;
};

export type ComparePage = {
  slug: string;
  meta: { title: string; description: string };
  /** ISO dates for the page's structured data. */
  published: string;
  modified: string;
  /** The day the prices were checked, as the page prints it. */
  checked: string;
  /** The names over the two columns of every table. */
  names: { own: string; rival: string };

  hero: {
    title: Title;
    lede: string;
    fits: { title: string; lines: string[]; own?: boolean }[];
    disclosure: string;
    actions: { cli: string; cost: string };
  };

  /** What happened to the competitor, as dated steps. */
  status?: { title: Title; body: string; steps: string[] };

  facts: { title: Title; opener: string; rows: FactRow[] };

  /** The same app on both platforms. */
  app: {
    title: Title;
    opener: string;
    body: string;
    own: { file: string; code: string; caption: string };
    rival: { name: string; unit: string; parts: { name: string; price: string }[]; caption: string };
    run: { title: string; rows: FactRow[] };
    idle: { title: string; own: number; rival: number; caption: string };
  };

  cost: {
    title: Title;
    opener: string;
    chart: {
      x: string;
      y: string;
      /** The largest AWS bill and the largest fee the chart shows. */
      maxSpend: number;
      maxFee: number;
      own: string;
      rival: string;
      /** The competitor's fee for the modeled app: the same at every AWS bill. */
      rivalFee: number;
      crossover: string;
      freeLimit: string;
      takeaway: string;
    };
    sizes: Size[];
    table: { columns: string[]; rows: { label: string; cells: string[] }[] };
    notes: string[];
    assumptions: { title: string; body: string };
  };

  /** Short parts, each a title and a paragraph. */
  more: { title: string; body: string }[];

  migrate: {
    title: Title;
    opener: string;
    steps: string[];
    map: { columns: string[]; rows: string[][] };
    note: string;
  };

  /** When the competitor is the better choice. */
  rivalWins: { title: Title; items: string[]; also: string };

  faq: { title: string; items: { q: string; a: string }[] };

  closing: {
    title: Title;
    line: string;
    actions: { signUp: string; cli: string };
    sources: { line: string; links: { label: string; href: string }[] };
  };
};
