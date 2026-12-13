import { type CollectionEntry, getCollection } from 'astro:content';
import { legacyPosts } from '../content/legacy/posts.ts';
import { AUTHORS, type AuthorKey } from './authors.ts';

export type BlogPost = CollectionEntry<'blog'>;
export type Series = NonNullable<BlogPost['data']['series']>;

/** What the index and the feed list: collection posts and the legacy HTML posts alike. */
export type ListedPost = {
  slug: string;
  title: string;
  description: string;
  date: Date;
  author: AuthorKey;
  /** The series day or the release, where the post has one. */
  label?: string;
};

const newestFirst = (a: { date: Date }, b: { date: Date }) => b.date.getTime() - a.date.getTime();

export const formatDate = (date: Date) =>
  date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

export const authorName = (key: AuthorKey) => AUTHORS[key].name;

const seriesLabel = (series: Series) => `${series.name} day ${series.day} of ${series.of}`;

/** What stands above a post's title: its day in a series, or the release it announces. */
export const postLabel = ({ series, kind, version }: BlogPost['data']) =>
  series ? seriesLabel(series) : kind === 'release' && version ? `Release ${version}` : undefined;

export const legacyListedPosts: ListedPost[] = legacyPosts.map(({ slug, title, note, date, author }) => ({
  slug,
  title,
  description: note,
  date: new Date(date),
  author
}));

/** Every collection post, drafts included: each one gets a page. */
export const getBlogPosts = async () => (await getCollection('blog')).toSorted((a, b) => newestFirst(a.data, b.data));

/** The posts the index and the feed list, newest first. Drafts are left out. */
export const getListedPosts = async (): Promise<ListedPost[]> =>
  [
    ...(await getBlogPosts())
      .filter((post) => !post.data.draft)
      .map(({ id, data }) => ({
        slug: id,
        title: data.title,
        description: data.description,
        date: data.date,
        author: data.author,
        label: postLabel(data)
      })),
    ...legacyListedPosts
  ].toSorted(newestFirst);

/** The previous and next published posts in the same series, by day. */
const seriesNeighbours = (post: BlogPost, posts: BlogPost[]) => {
  const { series } = post.data;
  if (!series) return undefined;
  const siblings = posts
    .filter((other) => other.data.series?.name === series.name && (!other.data.draft || other.id === post.id))
    .toSorted((a, b) => (a.data.series?.day ?? 0) - (b.data.series?.day ?? 0));
  const index = siblings.findIndex((other) => other.id === post.id);
  return { previous: siblings[index - 1], next: siblings[index + 1] };
};

export type PostLink = { href: string; title: string };
const linkTo = (slug: string, title: string): PostLink => ({ href: `/blog/${slug}`, title });

/**
 * The posts a reader goes on to from the end of a post. Inside a series they are the series' previous and next days.
 * Any other post gets the published posts written before and after it; a draft is placed by its own date.
 */
export const postNeighbours = async (slug: string, date: Date): Promise<{ previous?: PostLink; next?: PostLink }> => {
  const posts = await getBlogPosts();
  const post = posts.find((other) => other.id === slug);
  const inSeries = post && seriesNeighbours(post, posts);
  if (inSeries) {
    const link = (other: BlogPost | undefined) => other && linkTo(other.id, other.data.title);
    return { previous: link(inSeries.previous), next: link(inSeries.next) };
  }
  const others = (await getListedPosts()).filter((other) => other.slug !== slug);
  const newer = others.filter((other) => other.date.getTime() > date.getTime());
  const link = (other: ListedPost | undefined) => other && linkTo(other.slug, other.title);
  return { previous: link(others[newer.length]), next: link(newer.at(-1)) };
};
