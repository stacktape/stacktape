/**
 * Instance sizes of one family, in order. `autoResize` moves a database one size at a time within the family of its
 * bounds: `db.t4g.small` → `db.t4g.medium`, never to another family.
 */

const SIZE_ORDER = [
  'micro',
  'small',
  'medium',
  'large',
  'xlarge',
  '2xlarge',
  '4xlarge',
  '8xlarge',
  '12xlarge',
  '16xlarge',
  '24xlarge',
  '32xlarge',
  '48xlarge'
] as const;

/** `db.t4g.medium` → `{ family: 'db.t4g', size: 'medium', rank: 2 }`. Undefined for anything else. */
export const parseInstanceClass = (instanceClass: string) => {
  const match = /^(db\.[a-z0-9-]+)\.([a-z0-9]+)$/u.exec(instanceClass);
  if (!match) return undefined;
  const rank = (SIZE_ORDER as readonly string[]).indexOf(match[2]!);
  return rank < 0 ? undefined : { family: match[1]!, size: match[2]!, rank };
};

/** Every size from `smallest` to `largest`, both included, smallest first. Undefined when they are not one family. */
export const sizeLadder = (smallest: string, largest: string): string[] | undefined => {
  const low = parseInstanceClass(smallest);
  const high = parseInstanceClass(largest);
  if (!low || !high || low.family !== high.family || low.rank > high.rank) return undefined;
  return SIZE_ORDER.slice(low.rank, high.rank + 1).map((size) => `${low.family}.${size}`);
};

/** Where `instanceClass` sits against the bounds: inside, below `smallest`, above `largest`, or in another family. */
export const placeInBounds = (
  instanceClass: string,
  { smallest, largest }: { smallest: string; largest: string }
): 'inside' | 'below' | 'above' | 'other-family' => {
  const current = parseInstanceClass(instanceClass);
  const low = parseInstanceClass(smallest);
  const high = parseInstanceClass(largest);
  if (!current || !low || !high || current.family !== low.family) return 'other-family';
  if (current.rank < low.rank) return 'below';
  if (current.rank > high.rank) return 'above';
  return 'inside';
};
