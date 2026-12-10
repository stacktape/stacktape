import type { APIRoute, GetStaticPaths } from 'astro';
import { renderOpenGraphImage } from '../../../blog/og/render.ts';
import { getBlogPosts, legacyListedPosts, seriesLabel } from '../../../blog/posts.ts';

/** `/blog/<slug>/og.png`: every post's link preview image, drafts included so their previews can be checked. */
export const getStaticPaths = (async () => [
  ...(await getBlogPosts()).map(({ id, data }) => ({
    params: { slug: id },
    props: { title: data.title, label: data.series ? seriesLabel(data.series) : undefined }
  })),
  ...legacyListedPosts.map(({ slug, title }) => ({ params: { slug }, props: { title, label: undefined } }))
]) satisfies GetStaticPaths;

export const GET: APIRoute<{ title: string; label?: string }> = async ({ props }) =>
  new Response(new Uint8Array(await renderOpenGraphImage(props)), { headers: { 'Content-Type': 'image/png' } });
