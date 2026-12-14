import { flightcontrolRavion } from './data/flightcontrol-ravion';
import type { ComparePage } from './types';

/** Every comparison page. Adding a page is adding its data file here; `pages/compare/[slug].astro` renders it. */
export const COMPARE_PAGES: ComparePage[] = [flightcontrolRavion];
