/** Joins the class names that are set, skipping `false`, `null` and `undefined`. */
export const classes = (...values: Array<string | false | null | undefined>): string =>
  values.filter(Boolean).join(' ');
