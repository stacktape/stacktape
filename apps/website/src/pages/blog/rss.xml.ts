import rss from '@astrojs/rss';
import type { APIRoute } from 'astro';
import { authorName, getListedPosts } from '../../blog/posts.ts';

/** `/blog/rss.xml`: the published posts, newest first. Drafts are left out, as on the index. */
export const GET: APIRoute = async ({ site }) =>
  rss({
    title: 'Stacktape blog',
    description:
      'Posts about new Stacktape versions and deploying and running apps on AWS, written by the people who build Stacktape.',
    site: site ?? 'https://stacktape.com',
    items: (await getListedPosts()).map((post) => ({
      title: post.title,
      description: post.description,
      pubDate: post.date,
      link: `/blog/${post.slug}/`,
      // RSS's own <author> must be an email address; feed readers show dc:creator as the byline.
      customData: `<dc:creator>${authorName(post.author)}</dc:creator>`
    })),
    xmlns: { dc: 'http://purl.org/dc/elements/1.1/' },
    customData: '<language>en</language>'
  });
