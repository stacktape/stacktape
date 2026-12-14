import { describe, expect, test } from 'bun:test';
import { getConsoleUrl, getInstallMethod, getMarketingCta } from './marketing';

describe('links that count as a call to action', () => {
  test.each([
    ['https://console.stacktape.com/sign-up?utm_source=website&utm_content=home_hero', 'sign_up'],
    ['https://console.stacktape.com/?utm_source=website&utm_content=header', 'console'],
    ['https://console.stacktape.com/sign-in', 'console'],
    ['https://console.stacktape.com/api-keys', null],
    ['https://github.com/stacktape/stacktape', 'github'],
    ['https://github.com/stacktape', 'github'],
    ['https://github.com/stacktape-impostor/repo', null],
    ['https://github.com/microsoft/clarity', null],
    ['https://cal.com/stacktape/30min', 'book_call'],
    ['mailto:info@stacktape.com', 'contact'],
    ['https://docs.stacktape.com', 'docs'],
    ['https://docs.stacktape.com/cli/init', 'docs'],
    ['https://docs.stacktape.com/getting-started/quickstart/', 'get_started'],
    ['https://docs.stacktape.com/without-an-account/overview', 'get_started'],
    ['https://docs.stacktape.com/getting-started/starter-projects', 'starter_projects'],
    ['https://stacktape.com/pricing/', 'pricing'],
    ['https://stacktape.com/#install', 'get_started'],
    ['https://stacktape.com/pricing#flexible', null],
    ['https://stacktape.com/blog', null],
    ['https://example.com/pricing', null]
  ])('on the website, %s is %p', (href, cta) => {
    expect(getMarketingCta(new URL(href), 'stacktape.com')).toBe(cta as ReturnType<typeof getMarketingCta>);
  });

  test.each([
    ['https://docs.stacktape.com/getting-started/configure-your-stack/', 'get_started'],
    ['https://docs.stacktape.com/getting-started/starter-projects/', 'starter_projects'],
    // The docs' links to their own pages are navigation.
    ['https://docs.stacktape.com/cli/init/', null],
    ['https://stacktape.com/', null]
  ])('on the docs, %s is %p', (href, cta) => {
    expect(getMarketingCta(new URL(href), 'docs.stacktape.com')).toBe(cta as ReturnType<typeof getMarketingCta>);
  });
});

test('links to the Console say where the visitor came from', () => {
  expect(getConsoleUrl({ path: '/sign-up', source: 'website', placement: 'pricing_plans' })).toBe(
    'https://console.stacktape.com/sign-up?utm_source=website&utm_content=pricing_plans'
  );
  expect(getConsoleUrl({ source: 'docs', placement: 'docs_content' })).toBe(
    'https://console.stacktape.com/?utm_source=docs&utm_content=docs_content'
  );
});

// Every command the website and the docs offer for installing or first running the CLI.
test.each([
  ['npx stacktape init', 'npx'],
  ['npx stacktape@latest init', 'npx'],
  ['pnpm dlx stacktape init', 'pnpm'],
  ['bunx stacktape init', 'bun'],
  ['npm install -g stacktape', 'npm'],
  ['npm install stacktape', 'npm'],
  ['pnpm add -g stacktape', 'pnpm'],
  ['bun add stacktape', 'bun'],
  ['uv tool install stacktape', 'uv'],
  ['uv add --dev stacktape', 'uv'],
  ['uvx stacktape init', 'uvx'],
  ['curl -fsSL https://installs.stacktape.com/linux.sh | sh -s -- init', 'curl'],
  ['iex "& { $(irm https://installs.stacktape.com/windows.ps1) } init"', 'powershell'],
  ["$env:STACKTAPE_VERSION='3.7.1'; irm https://installs.stacktape.com/windows.ps1 | iex", 'powershell'],
  ['npx stacktape deploy --stage dev --region us-east-1', null],
  ['stacktape init', null],
  ['npm install express', null],
  // A CI configuration is not a visitor installing the CLI.
  ['steps:\n  - run: npx stacktape init', null]
])('copying %p installs with %p', (code, method) => {
  expect(getInstallMethod(code)).toBe(method as ReturnType<typeof getInstallMethod>);
});
