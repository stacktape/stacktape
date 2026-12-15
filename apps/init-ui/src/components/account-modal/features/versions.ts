/*
 * FOR THE OWNER'S REVIEW ONLY: the names of the six ways the modal can show what an account gives, for the review
 * switch. Removed with the versions he does not pick.
 */

export type FeaturesVersion = 1 | 2 | 3 | 4 | 5 | 6;

export const FEATURE_NAMES: Readonly<Record<FeaturesVersion, string>> = {
  1: 'Plain list',
  2: 'Three pictures',
  3: 'Console window',
  4: 'Your stack',
  5: 'With and without',
  6: 'After this deploy'
};
