import { type CollectionEntry, getCollection } from 'astro:content';
import { legacyPosts } from '../content/legacy/posts.ts';
import { AUTHORS, type AuthorKey } from './authors.ts';

export type BlogPost = CollectionEntry<'blog'>;
export type Series = NonNullable<BlogPost['data']['series']>;

/** What the index and the feed list: collection posts and the legacy HTML posts alike. */
export type ListedPost = { slug: string; title: string; description: string; date: Date; author: AuthorKey };

const newestFirst = (a: { date: Date }, b: { date: Date }) => b.date.getTime() - a.date.getTime();

export const formatDate = (date: Date) =>
  date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

export const authorName = (key: AuthorKey) => AUTHORS[key].name;

export const seriesLabel = (series: Series) => `${series.name} day ${series.day} of ${series.of}`;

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
        author: data.author
      })),
    ...legacyListedPosts
  ].toSorted(newestFirst);

/** The previous and next published posts in the same series, by day. */
export const seriesNeighbours = (post: BlogPost, posts: BlogPost[]) => {
  const { series } = post.data;
  if (!series) return {};
  const siblings = posts
    .filter((other) => other.data.series?.name === series.name && (!other.data.draft || other.id === post.id))
    .toSorted((a, b) => (a.data.series?.day ?? 0) - (b.data.series?.day ?? 0));
  const index = siblings.findIndex((other) => other.id === post.id);
  return { previous: siblings[index - 1], next: siblings[index + 1] };
};
