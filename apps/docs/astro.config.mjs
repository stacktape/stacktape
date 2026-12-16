import { createRequire } from 'node:module';

import { unified } from '@astrojs/markdown-remark';
import mdx from '@astrojs/mdx';
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import posthog from '@posthog/rollup-plugin';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import remarkGfm from 'remark-gfm';

import { apiReferenceDataPlugin } from './src/build/api-reference-data.ts';
import { REPO_ROOT } from './src/build/cli-generated-inputs.ts';
import { generatedRuntimeAssets } from './src/build/generated-runtime-assets.ts';
import { getGitLastModified } from './src/utils/git-dates.ts';
import { rehypeDocsLinks } from './src/utils/rehype-docs-links.ts';
import { rehypeHeadingAnchors } from './src/utils/rehype-heading-anchors.ts';
import { rehypeInlineCode } from './src/utils/rehype-inline-code.ts';
import { rehypeLists } from './src/utils/rehype-lists.ts';
import { remarkCodeToComponent } from './src/utils/remark-code-to-component.ts';
import { remarkDocsTransforms } from './src/utils/remark-docs-transforms.ts';
import { remarkFixJsxTemplateIndent } from './src/utils/remark-fix-jsx-template-indent.ts';
import { remarkV3Archive } from './src/utils/remark-v3-archive.ts';
import { SITE_REDIRECTS } from './src/utils/site-redirects.ts';
import { isV3Path } from './src/utils/v3-archive-routes.ts';

const SITE_URL = 'https://docs.stacktape.com';
const posthogSourceMapsEnabled = Boolean(process.env.POSTHOG_API_KEY && process.env.POSTHOG_PROJECT_ID);
const posthogSourceMapPlugin = posthogSourceMapsEnabled
  ? posthog({
      personalApiKey: process.env.POSTHOG_API_KEY,
      projectId: process.env.POSTHOG_PROJECT_ID,
      host: process.env.POSTHOG_HOST || 'https://eu.posthog.com',
      sourcemaps: {
        releaseName: 'stacktape-docs',
        releaseVersion: process.env.POSTHOG_RELEASE_VERSION || 'local',
        deleteAfterUpload: true
      }
    })
  : null;

/**
 * The infographics draw the Console's resource icons, which come from `aws-react-icons`. Its ESM index imports files
 * without extensions, which Node cannot load, so the development server takes the package's CommonJS index instead. Vite
 * could pre-bundle the package, but then Astro 7.5 loads its own modules twice and every page fails.
 */
const awsIconsInDevelopment = () => {
  const name = 'aws-react-icons';
  const from = new URL('../../packages/ui-react/package.json', import.meta.url).href;
  return {
    name: 'stacktape:aws-icons-in-development',
    apply: 'serve',
    enforce: 'pre',
    resolveId(id) {
      if (id === name && this.environment.name !== 'client') return `\0${name}`;
    },
    load(id) {
      if (id !== `\0${name}`) return;
      const names = Object.keys(createRequire(from)(name));
      return `import { createRequire } from 'node:module';
const icons = createRequire(${JSON.stringify(from)})(${JSON.stringify(name)});
export const { ${names.join(', ')} } = icons;`;
    }
  };
};

export default defineConfig({
  site: SITE_URL,
  trailingSlash: 'always',
  // Old URLs (v4 renames and v3 pages): src/utils/site-redirects.ts. The production CDN serves them as 301s.
  redirects: SITE_REDIRECTS,
  prefetch: {
    prefetchAll: true,
    defaultStrategy: 'hover'
  },
  markdown: {
    // Our own <CodeBlock> component highlights all tabs at build time, so
    // Astro's compile-time Shiki is disabled. Smartquotes would corrupt code and inline text.
    // Astro 7 replaced `markdown.{remarkPlugins,rehypePlugins,gfm,smartypants}` with a single
    // `processor` built via `unified({...})`; the MDX integration inherits the processor's plugins,
    // so these still apply to every `.mdx` page.
    syntaxHighlight: false,
    processor: unified({
      // GitHub's Markdown is added below instead, so one tilde stays a tilde: "~$2 (~$9 a month)" is not struck through.
      gfm: false,
      smartypants: false,
      // Astro injects heading ids and collects `headings` (used for the TOC); rehype-heading-anchors
      // runs that same step early to add each heading's link to itself. remark order matters: fix-jsx-template-indent (restores
      // verbatim code in `<CodeBlock tabs>` template literals, undoing MDX's multi-line dedent) →
      // v3 archive adaptation (archive pages only) → docs transforms → code-to-component (last, so
      // it converts every resulting code node).
      remarkPlugins: [
        [remarkGfm, { singleTilde: false }],
        remarkFixJsxTemplateIndent,
        remarkV3Archive,
        remarkDocsTransforms,
        remarkCodeToComponent
      ],
      rehypePlugins: [rehypeLists, rehypeDocsLinks, rehypeHeadingAnchors, rehypeInlineCode]
    })
  },
  integrations: [
    react(),
    mdx(),
    generatedRuntimeAssets(),
    sitemap({
      // The v3 archive is noindex and stays out of the sitemap.
      filter: (page) => !isV3Path(new URL(page).pathname),
      serialize(item) {
        const pathname = new URL(item.url).pathname;
        const sourcePath = pathname === '/' ? 'content/index.mdx' : `content${pathname.replace(/\/$/, '')}.mdx`;
        const lastModified = getGitLastModified(sourcePath);
        return lastModified ? { ...item, lastmod: new Date(lastModified) } : item;
      }
    })
  ],
  vite: {
    plugins: [
      apiReferenceDataPlugin(),
      awsIconsInDevelopment(),
      tailwindcss(),
      ...(posthogSourceMapPlugin ? [posthogSourceMapPlugin] : [])
    ],
    ssr: {
      // Loaded by Node, `morphicons/react` (the copy icon) would bring that package's own React, a second copy.
      noExternal: ['aws-react-icons', 'morphicons']
    },
    resolve: {
      // Force a single React copy. Without this, a mid-session dep re-optimization can momentarily
      // resolve a second React instance for some islands → "Invalid hook call / more than one copy
      // of React" during SSR.
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime']
    },
    server: {
      // `src/utils/starter-projects.ts` reads generated metadata from `apps/cli`.
      fs: { allow: [REPO_ROOT] }
    }
  }
});
