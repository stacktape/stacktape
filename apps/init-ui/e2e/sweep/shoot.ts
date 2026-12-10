/**
 * Photographs the wizard's states for a design review: `journey()` collects the flows of one journey, a flow walks one
 * scripted world, and each `shoot` is one state, saved as viewport-sized pictures plus the visible text.
 *
 *   const { flow } = journey('w1-arrive');
 *   flow('expired link', { project: 'saas-starter' }, async ({ page, start, shoot }) => {
 *     const wizard = await start();
 *     await shoot({ title: 'Expired link', note: 'They opened the link a second time.', reach: async () => {...} });
 *   });
 *
 * `reach` takes the page to the state. When it throws, the step is recorded with the problem and a picture of what was
 * there instead, and the flow goes on. The pictures get their numbers when the run ends (`teardown.ts`).
 *
 * SWEEP_OUT: where the journey folders go. SWEEP_ONLY: comma-separated step slugs; only flows holding one of them run
 * and only those steps are saved, under the numbers they already have.
 */

import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import type { Page, TestInfo } from '@playwright/test';
import { test, type ScriptedWizard, type WizardScenario } from '../fixtures';
import { knownFlowsOf, onlySlugs, rawDirectory, SIZES, slugOf, type RawStep, type Size } from './output';

export type Shot = {
  title: string;
  /** What the customer did just before and what world this is: the judge sees the picture and this line only. */
  note: string;
  /** Takes the page to the state. */
  reach?: () => Promise<unknown>;
  /** The sizes the step is photographed at. Elsewhere `reach` still runs, for the steps after it. */
  sizes?: readonly Size[];
  /** An open menu, dialog or tooltip: one picture of the viewport, nothing scrolled. */
  overlay?: boolean;
  /** The pointer is part of the state: leave it where `reach` put it. */
  hover?: boolean;
  /** The middle of an animation: no waiting for the page to settle. */
  moving?: boolean;
  /** One picture of the viewport as it is scrolled now. */
  viewportOnly?: boolean;
  /** Also scroll the code editor to its end. */
  editor?: boolean;
  /** Another page than the flow's own (a second tab). */
  on?: Page;
};

export type FlowContext = {
  page: Page;
  size: Size;
  isPhone: boolean;
  scenario: WizardScenario;
  /** Starts the scripted CLI and opens the page (`open: false` only starts it). */
  start: (options?: { open?: boolean; scenario?: Partial<WizardScenario> }) => Promise<ScriptedWizard>;
  shoot: (shot: Shot) => Promise<void>;
};

const MAX_PARTS = 6;
const SCROLL_SHARE = 0.85;

/** Waits until fonts are there, no skeleton shows, finite animations ended and the page stopped changing. */
export const settle = async (page: Page) => {
  await page
    .evaluate(async () => {
      // Runs in the page, so what it needs is declared in it.
      /* oxlint-disable unicorn/consistent-function-scoping */
      const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
      await document.fonts.ready;
      const isBusy = () =>
        [...document.querySelectorAll('[class*="skeleton" i]')].some(
          (element) => element.getBoundingClientRect().width > 0
        ) ||
        document.getAnimations().some((animation) => {
          const end = animation.effect?.getComputedTiming().endTime;
          return animation.playState === 'running' && typeof end === 'number' && Number.isFinite(end);
        });
      /* oxlint-enable unicorn/consistent-function-scoping */
      let changedAt = performance.now();
      const observer = new MutationObserver(() => (changedAt = performance.now()));
      observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      const deadline = performance.now() + 4000;
      /* oxlint-disable no-await-in-loop -- waiting for the page */
      do await sleep(60);
      while (performance.now() < deadline && (isBusy() || performance.now() - changedAt < 350));
      /* oxlint-enable no-await-in-loop */
      observer.disconnect();
    })
    .catch(() => {});
};

/** Scrolls the page on, then the panes inside it once the page is at its end. False when nothing moved. */
const scrollOn = async (page: Page, editor: boolean): Promise<boolean> => {
  const moved = await page.evaluate((share) => {
    const root = document.scrollingElement!;
    const before = root.scrollTop;
    root.scrollTo({ top: before + window.innerHeight * share, behavior: 'instant' });
    if (root.scrollTop - before > 24) return true;
    let anyMoved = false;
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      const style = getComputedStyle(element);
      if (!/(auto|scroll)/.test(style.overflowY) || element.scrollHeight - element.clientHeight < 24) continue;
      const box = element.getBoundingClientRect();
      if (box.width < 180 || box.height < 150 || element.closest('.monaco-editor, textarea') !== null) continue;
      if (box.bottom < 0 || box.top > window.innerHeight) continue;
      const from = element.scrollTop;
      element.scrollTo({ top: from + element.clientHeight * share, behavior: 'instant' });
      if (element.scrollTop - from > 24) anyMoved = true;
    }
    return anyMoved;
  }, SCROLL_SHARE);
  if (moved || !editor) return moved;
  const code = page.locator('.monaco-editor:visible').first();
  const box = await code.boundingBox().catch(() => null);
  if (box === null) return false;
  const lines = () => code.locator('.view-lines').innerText();
  const before = await lines();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, box.height * SCROLL_SHARE);
  await page.waitForTimeout(250);
  await page.mouse.move(0, 0);
  return (await lines()) !== before;
};

const scrollBack = (page: Page) =>
  page
    .evaluate(() => {
      window.scrollTo({ top: 0, behavior: 'instant' });
      for (const element of document.querySelectorAll<HTMLElement>('body *')) {
        if (element.scrollTop > 0 && element.closest('.monaco-editor') === null) element.scrollTop = 0;
      }
    })
    .catch(() => {});

const visibleText = (page: Page) =>
  page
    .evaluate(() => {
      const fields = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')]
        .filter((field) => field.getBoundingClientRect().width > 4 && field.closest('.monaco-editor') === null)
        .map((field) =>
          field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')
            ? field.checked
              ? `[chosen] ${field.closest('label')?.innerText.replaceAll('\n', ' ') ?? field.ariaLabel ?? ''}`
              : ''
            : `[field] ${field.ariaLabel ?? field.name}: ${field.type === 'password' ? '(hidden)' : field.value} (placeholder: ${field.placeholder})`
        )
        .filter((line) => line !== '');
      return [document.body.innerText, ...fields].join('\n');
    })
    .catch(() => '');

/** What the page itself threw, per page: the likeliest reason a step was not reached. */
const crashes = new WeakMap<Page, string>();

const takeShot = async (options: {
  page: Page;
  testInfo: TestInfo;
  journeyId: string;
  flow: string;
  flowIndex: number;
  shotIndex: number;
  scenario: WizardScenario;
  shot: Shot;
}) => {
  const { page, testInfo, journeyId, shot } = options;
  const size = testInfo.project.name as Size;
  const isLeftOut = shot.sizes !== undefined && !shot.sizes.includes(size);
  const slug = slugOf(shot.title);

  let problem: string | undefined;
  try {
    await shot.reach?.();
  } catch (error) {
    problem = stripVTControlCharacters(error instanceof Error ? error.message : String(error)).slice(0, 400);
    const crash = crashes.get(page);
    if (crash !== undefined) problem += `\nThe page threw: ${crash}`;
  }
  if (isLeftOut || (onlySlugs !== undefined && !onlySlugs.has(slug))) return;

  const directory = rawDirectory(journeyId);
  mkdirSync(directory, { recursive: true });
  const base = `${slug}-${size}`;
  const pictures: string[] = [];
  const picture = async () => {
    const name = `${base}-${pictures.length + 1}.png`;
    await page.screenshot({ path: join(directory, name), animations: 'allow', caret: 'hide' });
    pictures.push(name);
  };
  let text = '';
  try {
    if (shot.hover !== true) await page.mouse.move(0, 0);
    if (shot.moving !== true) await settle(page);
    await picture();
    text = await visibleText(page);
    if (shot.overlay !== true && shot.viewportOnly !== true && shot.moving !== true && shot.hover !== true) {
      /* oxlint-disable no-await-in-loop -- one picture after another */
      while (pictures.length < MAX_PARTS && (await scrollOn(page, shot.editor === true))) {
        await page.waitForTimeout(120);
        await picture();
      }
      /* oxlint-enable no-await-in-loop */
      if (pictures.length > 1) await scrollBack(page);
    }
  } catch (error) {
    problem ??= `The picture failed: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`;
  }
  for (let part = pictures.length + 1; part <= MAX_PARTS; part += 1) {
    rmSync(join(directory, `${base}-${part}.png`), { force: true });
  }
  writeFileSync(join(directory, `${base}.txt`), text);
  const record: RawStep = {
    run: process.env.SWEEP_RUN ?? '',
    journey: journeyId,
    flow: options.flow,
    order: [options.flowIndex, options.shotIndex],
    slug,
    title: shot.title,
    note: shot.note,
    scenario: options.scenario,
    size,
    pictures,
    text: `${base}.txt`,
    ...(problem === undefined ? {} : { problem })
  };
  writeFileSync(join(directory, `${base}.json`), JSON.stringify(record, null, 2));
};

export const journey = (id: string) => {
  const flows: string[] = [];
  const slugs = new Set<string>();

  const flow = (
    name: string,
    scenario: WizardScenario,
    body: (context: FlowContext) => Promise<void>,
    options: { sizes?: readonly Size[] } = {}
  ) => {
    const flowIndex = flows.push(name) - 1;
    test(name, async ({ page, startWizard }, testInfo) => {
      const size = testInfo.project.name as Size;
      test.skip(options.sizes !== undefined && !options.sizes.includes(size), `Not at ${size}`);
      const known = onlySlugs === undefined ? undefined : knownFlowsOf(id, onlySlugs);
      test.skip(known !== undefined && !known.has(name), 'Holds none of the steps in SWEEP_ONLY');

      const directory = rawDirectory(id);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'flows.json'), JSON.stringify(flows));
      writeFileSync(
        join(directory, `${slugOf(name)}-${size}.flow`),
        JSON.stringify({ run: process.env.SWEEP_RUN, flow: name, size })
      );

      let shotIndex = 0;
      const shoot = async (shot: Shot) => {
        const slug = slugOf(shot.title);
        if (slugs.has(`${size} ${slug}`)) throw new Error(`Two steps of ${id} are called "${shot.title}".`);
        slugs.add(`${size} ${slug}`);
        shotIndex += 1;
        await takeShot({
          page: shot.on ?? page,
          testInfo,
          journeyId: id,
          flow: name,
          flowIndex,
          shotIndex,
          scenario,
          shot
        });
      };
      page.on('pageerror', (error) => {
        // The editor's way of saying that it dropped a question it no longer needs answered.
        if (error.message.startsWith('Canceled')) return;
        crashes.set(page, (error.stack ?? error.message).slice(0, 800));
      });
      const start: FlowContext['start'] = async ({ open = true, scenario: change } = {}) => {
        const wizard = await startWizard({ ...scenario, ...change });
        if (open) {
          await page.goto(wizard.url);
          await page.locator('.w-main > *').first().waitFor();
        }
        return wizard;
      };
      try {
        await body({ page, size, isPhone: size === 'phone', scenario, start, shoot });
      } catch (error) {
        const note = `The flow "${name}" stopped here.`;
        await shoot({
          title: `Stopped: ${name}`,
          note,
          viewportOnly: true,
          reach: () => Promise.reject(error as Error)
        });
      }
    });
  };
  return { flow };
};

export { SIZES };
