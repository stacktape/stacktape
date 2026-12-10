import { defineCollection } from 'astro:content';
import { z } from 'astro/zod';
import { glob } from 'astro/loaders';
import { AUTHORS } from './blog/authors.ts';

/**
 * Blog posts: one folder per post, `src/content/blog/<slug>/index.mdx`, with its images and videos beside it. The
 * folder name is the URL (`/blog/<slug>`). src/content/blog/README.md is the authoring reference.
 */
const blog = defineCollection({
  loader: glob({
    pattern: '*/index.mdx',
    base: './src/content/blog',
    generateId: ({ entry }) => entry.split('/')[0] ?? entry
  }),
  schema: ({ image }) =>
    z
      .object({
        title: z.string().min(1),
        /** One or two sentences: the index, the feed, search results and link previews show it. */
        description: z.string().min(1),
        date: z.coerce.date(),
        author: z.enum(Object.keys(AUTHORS) as [keyof typeof AUTHORS, ...(keyof typeof AUTHORS)[]]),
        kind: z.enum(['release', 'launch', 'post']),
        /** The CLI version a release post announces, such as `4.2.0`. */
        version: z
          .string()
          .regex(/^\d+\.\d+\.\d+(?:-[\w.]+)?$/)
          .optional(),
        series: z
          .object({ name: z.string().min(1), day: z.number().int().positive(), of: z.number().int().positive() })
          .refine(({ day, of }) => day <= of, 'series.day must not be greater than series.of')
          .optional(),
        cover: image().optional(),
        /** Built and reachable by URL, but `noindex` and absent from the index, the feed and the sitemap. */
        draft: z.boolean().default(false)
      })
      .strict()
      .refine((post) => post.kind !== 'release' || post.version, 'A release post needs `version`.')
});

export const collections = { blog };
