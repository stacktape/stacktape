/**
 * The id of the start card's tabs. Each way's tab is `${WAY_TABS_ID}-tab-${way}`: the panes name their tab by it, and
 * "Get started" links select the local one by it. In a file of its own, so the page's small script does not load the
 * tabs component to read it.
 */
export const WAY_TABS_ID = 'lb-ways';
