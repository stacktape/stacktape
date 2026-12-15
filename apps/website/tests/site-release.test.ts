import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { redirectFunctionCode } from '../src/build/redirects.ts';
import redirects from '../src/build/site-redirects.json' with { type: 'json' };
import oldUrls from './old-urls.json' with { type: 'json' };

type Query = Record<string, { value: string; multiValue?: { value: string }[] }>;
type Request = { uri: string; querystring: Query };
type Redirect = { statusCode: number; headers: { location: { value: string } } };
const handle = runInNewContext(`${redirectFunctionCode()}; handler`) as (event: {
  request: Request;
}) => Request | Redirect;
const responseFor = (uri: string, querystring: Query = {}) => handle({ request: { uri, querystring } });

const directory = mkdtempSync(join(tmpdir(), 'stacktape-website-'));
const pageExists = (pathname: string) =>
  existsSync(join(directory, pathname, 'index.html')) ||
  (/\.[^/]+$/.test(pathname) && existsSync(join(directory, pathname)));

before(() => {
  execFileSync('pnpm', ['exec', 'astro', 'build', '--outDir', directory], {
    env: { ...process.env, STACKTAPE_WEBSITE_STAGE: 'production' },
    stdio: 'pipe'
  });
});
after(() => rmSync(directory, { recursive: true, force: true }));

test('every v3 URL has a public page or a permanent redirect to a valid destination', () => {
  for (const { url } of oldUrls) {
    const { pathname } = new URL(url);
    const response = responseFor(pathname);
    if ('statusCode' in response) {
      assert.equal(response.statusCode, 301, pathname);
    } else {
      assert.ok(pageExists(pathname), pathname);
    }
  }
  for (const [pathname, destination] of Object.entries(redirects)) {
    for (const uri of [pathname, `${pathname}/`]) {
      const response = responseFor(uri);
      assert.ok('statusCode' in response, uri);
      assert.equal(response.statusCode, 301, uri);
      assert.equal(response.headers.location.value, destination, uri);
    }
    const target = new URL(destination, 'https://stacktape.com');
    if (target.hostname === 'stacktape.com') {
      assert.ok(pageExists(target.pathname), destination);
      assert.ok(!('statusCode' in responseFor(target.pathname)), destination);
    } else {
      assert.equal(target.origin, 'https://docs.stacktape.com');
    }
  }
});

test('the CDN keeps repeat, bare and encoded query parameters', () => {
  const response = responseFor('/careers/', {
    tag: { value: 'first', multiValue: [{ value: 'first' }, { value: 'two%20words' }] },
    flag: { value: '' }
  });
  assert.ok('statusCode' in response);
  assert.equal(response.headers.location.value, '/?tag=first&tag=two%20words&flag');
});

test('the former README and benchmarks addresses redirect to the homepage', () => {
  for (const pathname of ['readme', 'benchmarks']) {
    const html = readFileSync(join(directory, pathname, 'index.html'), 'utf8');
    assert.match(html, /<meta http-equiv="refresh" content="0;url=\/">/, pathname);
  }
});

const pages = () =>
  readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.html'))
    .map((path) => ({ path, html: readFileSync(join(directory, path), 'utf8') }))
    // Astro's redirect pages only refresh to another address.
    .filter(({ html }) => !html.includes('http-equiv="refresh"'));

/** The code a page loads at once: its script files and everything they import statically, so not `import()`. */
const eagerCode = (html: string) => {
  const files = [...html.matchAll(/<script\b[^>]*?src="(\/[^"]+)"/g)].map(([, src]) => join(directory, src ?? ''));
  for (const file of files) {
    const code = readFileSync(file, 'utf8');
    for (const [, path] of code.matchAll(/(?:from|import)\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const imported = join(dirname(file), path ?? '');
      if (!files.includes(imported)) files.push(imported);
    }
  }
  return [html, ...files.map((file) => readFileSync(file, 'utf8'))].join('\n');
};

test('every page starts PostHog once it has loaded, without loading it up front, and none starts Plausible', () => {
  for (const { path, html } of pages()) {
    const code = eagerCode(html);
    assert.doesNotMatch(code, /plausible/i, path);
    assert.match(code, /form-submissions\.stacktape\.com/, path);
    assert.match(code, /requestIdleCallback/, path);
    // Only posthog-js names this event. It is 270 kB, so it must stay in a chunk the page imports when idle.
    assert.doesNotMatch(code, /\$pageleave/, path);
  }
});

test('every link to the Console says which part of the website it stands in', () => {
  for (const { path, html } of pages()) {
    const links = [...html.matchAll(/href="(https:\/\/console\.stacktape\.com[^"]*)"/g)].map(([, href]) => href ?? '');
    for (const href of links) {
      assert.match(href, /\/(?:sign-up)?\?utm_source=website&(?:amp;|#38;)?utm_content=[a-z_]+$/, `${path}: ${href}`);
    }
  }
  const home = readFileSync(join(directory, 'index.html'), 'utf8');
  assert.match(home, /sign-up\?utm_source=website&(?:amp;|#38;)?utm_content=home_hero/);
  assert.match(home, /sign-up\?utm_source=website&(?:amp;|#38;)?utm_content=home_closing/);
  assert.match(home, /sign-up\?utm_source=website&(?:amp;|#38;)?utm_content=header/);
});

test('the home page is indexable and has the places the header and footer link to', () => {
  const html = readFileSync(join(directory, 'index.html'), 'utf8');
  assert.match(html, /<link rel="canonical" href="https:\/\/stacktape\.com\/">/);
  assert.doesNotMatch(html, /<meta name="robots"/);
  const inPage = [...html.matchAll(/href="\/?#([a-z-]+)"/g)].map(([, id]) => id);
  assert.ok(inPage.includes('infrastructure'), inPage.join(', '));
  for (const id of inPage) assert.match(html, new RegExp(` id="${id}"`), id);
});

test('the release excludes studies and publishes crawlable site files', () => {
  for (const excluded of ['d', 'hire', 'lens', 'preview', 'session', 'sheet', 'stack', 'status', 'studies']) {
    assert.ok(!existsSync(join(directory, excluded)), excluded);
    assert.ok(!existsSync(join(directory, `${excluded}.html`)), excluded);
  }
  const sitemap = readFileSync(join(directory, 'sitemap.xml'), 'utf8');
  for (const page of ['/', '/pricing', '/blog', '/privacy-policy', '/terms-of-use']) {
    assert.match(sitemap, new RegExp(`<loc>https://stacktape\\.com${page === '/' ? '/' : page + '/?'}<\\/loc>`));
  }
  assert.doesNotMatch(sitemap, /\/(?:d|hire|lens|preview|session|sheet|stack|status|studies|404)(?:\/|<)/);
  assert.match(readFileSync(join(directory, 'robots.txt'), 'utf8'), /Sitemap: https:\/\/stacktape\.com\/sitemap\.xml/);
  assert.match(readFileSync(join(directory, '404.html'), 'utf8'), /Page not found/);
});

test('the release publishes auth.md, which sends agents to the CLI sign-in', () => {
  const authMd = readFileSync(join(directory, 'auth.md'), 'utf8');
  assert.match(authMd, /^# auth\.md\n/);
  assert.match(authMd, /stacktape login --no-browser/);
  // Agents fetch it as plain text; a character outside ASCII would depend on the charset the CDN declares.
  assert.ok([...authMd].every((character) => character === '\n' || (character >= ' ' && character <= '~')));
});

const blogPage = (slug: string) => readFileSync(join(directory, 'blog', slug, 'index.html'), 'utf8');
const DRAFTS = ['kitchen-sink'];
const PUBLISHED = ['stacktape-v4', 'stacktape-4-2-0', 'stacktape-4-1-0'];
const LEGACY = ['ecs-enhanced-deployment', 'why-i-do-not-use-load-balancer'];

test('blog posts keep their URLs, and drafts are reachable but hidden from search, the index, the feed and the sitemap', () => {
  for (const slug of LEGACY) {
    assert.match(blogPage(slug), new RegExp(`<link rel="canonical" href="https://stacktape\\.com/blog/${slug}/">`));
  }
  const index = readFileSync(join(directory, 'blog', 'index.html'), 'utf8');
  const feed = readFileSync(join(directory, 'blog', 'rss.xml'), 'utf8');
  const sitemap = readFileSync(join(directory, 'sitemap.xml'), 'utf8');
  for (const slug of DRAFTS) {
    assert.match(blogPage(slug), /<meta name="robots" content="noindex, nofollow">/, slug);
    assert.doesNotMatch(index, new RegExp(`href="/blog/${slug}"`), slug);
    assert.doesNotMatch(feed, new RegExp(`/blog/${slug}/`), slug);
    assert.doesNotMatch(sitemap, new RegExp(`/blog/${slug}/`), slug);
  }
  for (const slug of PUBLISHED) {
    assert.match(index, new RegExp(`href="/blog/${slug}"`), slug);
    assert.match(feed, new RegExp(`/blog/${slug}/`), slug);
    assert.match(sitemap, new RegExp(`/blog/${slug}/`), slug);
  }
  // Newest first: the August 2024 post before the February one.
  assert.ok(index.indexOf(`/blog/${LEGACY[1]}`) < index.indexOf(`/blog/${LEGACY[0]}`));
  assert.match(
    index,
    /<link rel="alternate" type="application\/rss\+xml" title="Stacktape blog" href="\/blog\/rss\.xml">/
  );
});

test('the feed lists the published posts with absolute links, dates and authors', () => {
  const feed = readFileSync(join(directory, 'blog', 'rss.xml'), 'utf8');
  assert.match(feed, /^<\?xml version="1\.0" encoding="UTF-8"\?><rss version="2\.0"/);
  const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => item ?? '');
  assert.equal(items.length, PUBLISHED.length + LEGACY.length);
  for (const item of items) {
    assert.match(item, /<link>https:\/\/stacktape\.com\/blog\/[a-z0-9-]+\/<\/link>/);
    assert.match(item, /<pubDate>\w{3}, \d{2} \w{3} \d{4} 00:00:00 GMT<\/pubDate>/);
    assert.match(item, /<dc:creator>(?:Matúš Čongrády|Šimon Obetko)<\/dc:creator>/);
  }
});

test('every post has its own 1200 × 630 Open Graph image, and other pages keep the shared one', () => {
  for (const slug of [...PUBLISHED, ...LEGACY, ...DRAFTS]) {
    const png = readFileSync(join(directory, 'blog', slug, 'og.png'));
    assert.equal(png.subarray(1, 4).toString(), 'PNG', slug);
    assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630], slug);
    assert.match(
      blogPage(slug),
      new RegExp(`<meta property="og:image" content="https://stacktape\\.com/blog/${slug}/og\\.png">`)
    );
  }
  assert.match(
    readFileSync(join(directory, 'pricing', 'index.html'), 'utf8'),
    /<meta property="og:image" content="https:\/\/stacktape\.com\/brand\/open-graph\.png">/
  );
});

test('the reference post renders every blog component at build time', () => {
  const html = blogPage('kitchen-sink');
  assert.match(html, /Launch day 3 of 15/);
  for (const lang of ['ts', 'yaml', 'bash', 'diff']) assert.match(html, new RegExp(`class="code" data-lang="${lang}"`));
  assert.match(html, /class="code__title code__title--file">stacktape\.ts</);
  assert.match(html, /class="line highlighted"/);
  assert.match(html, /class="line diff remove"/);
  assert.match(html, /class="line diff add"/);
  assert.match(html, /class="line command"/);
  assert.match(html, /data-copy/);
  for (const kind of ['note', 'warning', 'limits']) assert.match(html, new RegExp(`callout--${kind}`));
  for (const badge of ['Open-source CLI', 'Console', 'Preview'])
    assert.match(html, new RegExp(`post-badge[^>]*>${badge}<`));
  assert.match(html, /<img[^>]+srcset="[^"]+"[^>]+width="\d+"[^>]+height="\d+"/);
  assert.match(html, /<video[^>]+preload="none"[^>]+poster="[^"]+"/);
  assert.match(html, /<div class="post-table"><table>/);
  assert.match(html, /<details>\s*<summary>/);
  assert.match(html, /<a class="post-heading__anchor" href="#turning-it-on"/);
  // Shiki runs at build time only: no highlighter reaches the browser.
  assert.doesNotMatch(html, /shiki/i);
});

const COMPARISONS = [
  { slug: 'stacktape-vs-flightcontrol', rival: 'Flightcontrol' },
  { slug: 'stacktape-vs-ravion', rival: 'Ravion' }
];

test('a comparison page is indexable, carries its structured data and has its numbers in tables', () => {
  const sitemap = readFileSync(join(directory, 'sitemap.xml'), 'utf8');
  for (const { slug } of COMPARISONS) {
    const html = readFileSync(join(directory, 'compare', slug, 'index.html'), 'utf8');
    assert.match(html, new RegExp(`<link rel="canonical" href="https://stacktape\\.com/compare/${slug}/?">`));
    assert.doesNotMatch(html, /<meta name="robots"/);
    const data = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map(
      ([, json]) => JSON.parse(json ?? '') as { '@type': string; dateModified?: string }
    );
    assert.deepEqual(data.map((item) => item['@type']).toSorted(), ['Article', 'BreadcrumbList']);
    assert.equal(data.find((item) => item['@type'] === 'Article')?.dateModified, '2026-12-16');
    // Seven groups of features, the monthly cost and the names of the same things.
    assert.equal(html.match(/<table/g)?.length, 9, slug);
    assert.match(html, /Prices checked 16 December 2026/);
    assert.match(sitemap, new RegExp(`/compare/${slug}/?<`));
    const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => id);
    assert.equal(new Set(ids).size, ids.length, `${slug} has an id twice`);
  }
});

test('a comparison page speaks of one competitor and sends nobody to the docs', () => {
  for (const { slug } of COMPARISONS) {
    const html = readFileSync(join(directory, 'compare', slug, 'index.html'), 'utf8');
    const main = /<main[\s\S]*<\/main>/.exec(html)?.[0] ?? '';
    assert.ok(main.includes('</h1>'), slug);
    assert.doesNotMatch(main, /docs\.stacktape\.com/, slug);
    for (const { rival } of COMPARISONS.filter((other) => other.slug !== slug))
      assert.doesNotMatch(html, new RegExp(rival, 'i'), `${slug} names ${rival}`);
  }
});
