import type { Headline, Touch } from '../../home/heroes/h5/Hero.astro';

/**
 * Hero variants for the owner to judge on the real home page. These pages are noindex, not linked from the site and
 * left out of the sitemap; delete this folder before anything merges.
 *
 * Touch candidates of our own, beyond tilt and edge, and why none was built:
 * 1. The headline tape cut straight at the start and torn only at the end: changes the logo's two toothed ends, and
 *    edge already tells the roll story.
 * 2. The logo's four large teeth on the headline tape: breaks "teeth stay small".
 * 3. Teal tape as the text-selection colour: any SaaS site can do this.
 * 4. The grey "Open source" label tilted the other way: decoration that adds nothing tilt does not already say.
 * 5. The tape running on under the setup card: reads as tape holding the card.
 */
export const variants: { slug: string; headline: Headline; touches: Touch[]; description: string }[] = [
  { slug: 'a', headline: 'a', touches: [], description: '"The best way to use AWS" plain, the rest on the tape.' },
  { slug: 'b', headline: 'b', touches: [], description: '"The best way to use AWS" on the tape, the rest plain.' },
  {
    slug: 'c',
    headline: 'c',
    touches: [],
    description: 'Three lines: "The best way" / "to use AWS" big, the tape line smaller under them.'
  },
  { slug: 'tilt', headline: 'a', touches: ['tilt'], description: 'Setting a, its tape about 0.8° off level.' },
  {
    slug: 'edge',
    headline: 'a',
    touches: ['edge'],
    description: 'Setting a, its tape pulled in from the left edge of the screen.'
  },
  {
    slug: 'c-tilt',
    headline: 'c',
    touches: ['tilt'],
    description: 'Setting c, its tape about 0.8° off level.'
  },
  {
    slug: 'all',
    headline: 'a',
    touches: ['tilt'],
    description:
      'Setting a with every touch worth keeping: only tilt, because a long tilted strip from the edge reads as a swoosh.'
  }
];
