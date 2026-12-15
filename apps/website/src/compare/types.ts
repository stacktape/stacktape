/**
 * What one comparison page is made of. A page is a data file in `compare/data` that fills this shape; the dynamic page
 * `pages/compare/[slug].astro` renders any of them. A part that a page leaves out is not drawn.
 *
 * In a line of copy, what stands between backticks is code.
 */

/** A headline with one phrase on the teal tape. `tape` must be a part of `text`; without it the headline is plain. */
export type Title = { text: string; tape?: string };

export type Cell = {
  text: string;
  /** A drawn check or cross before the text, where the answer is yes or no. Without text the mark is the whole value. */
  mark?: 'yes' | 'no';
  /** A second, quiet line under the value. */
  detail?: string;
};

/** A row of a table that compares the platforms. Columns are counted from Stacktape, which is 0. */
export type FactRow = {
  label: string;
  own: Cell;
  rivals: Cell[];
  /** The columns that are better in this row. A row that depends on the buyer, or is a plain fact, names none. */
  better?: number[];
};

/** A month's bill on one platform. */
export type Bill = { aws: number; fee: number };

/** One size of the modeled app, with its bill in every column. */
export type Size = { name: string; own: Bill; rivals: Bill[] };

/** A config file shown whole, with a line on what it holds. */
export type ConfigFile = { file: string; code: string; caption: string };

export type ComparePage = {
  slug: string;
  meta: { title: string; description: string };
  /** ISO dates for the page's structured data. */
  published: string;
  modified: string;
  /** The day the prices were checked, as the page prints it. */
  checked: string;
  /** The names over the columns of every table: Stacktape, then one competitor or two in the order the page keeps. */
  names: { own: string; rivals: string[] };

  hero: {
    title: Title;
    lede: string;
    /** What each product is, in one or two sentences, in column order. */
    fits: { title: string; line: string }[];
    disclosure: string;
    actions: { cli: string; cost: string };
  };

  facts: { title: Title; opener?: string; rows: FactRow[]; note?: string };

  /** The same app on every platform. */
  app: {
    title: Title;
    opener: string;
    own: ConfigFile;
    rival?: ConfigFile;
    /** A competitor that is set up from priced parts instead of a file. */
    parts?: { name: string; unit: string; items: { name: string; price: string }[]; caption: string };
    run: { title: string; rows: FactRow[] };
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

  /** Short parts, each a title and a paragraph. */
  more: { title: string; body: string }[];

  migrate: {
    title: Title;
    steps: string[];
    /** The names of the same thing: a column per competitor, then Stacktape's, then what to check. */
    map: { columns: string[]; rows: string[][] };
  };

  /** When a competitor is the better choice. */
  rivalWins: { title: Title; items: string[] };

  faq: { title: string; items: { q: string; a: string }[] };

  closing: {
    title: Title;
    line: string;
    actions: { signUp: string; cli: string };
    sources: { line: string; links: { label: string; href: string }[] };
  };
};
