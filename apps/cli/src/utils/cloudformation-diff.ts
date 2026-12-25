import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import get from 'lodash/get';
import isObject from 'lodash/isObject';
import mapValues from 'lodash/mapValues';

/**
 * The library that compares CloudFormation templates, loaded on first use: it reads AWS's whole resource specification,
 * and only a command that updates a stack compares templates.
 */
export const cloudformationDiff = (): typeof import('@aws-cdk/cloudformation-diff') =>
  require('@aws-cdk/cloudformation-diff');

/** Starts a value that the library must compare as text. No template contains this character, which has no meaning. */
const MARK = '\uE000';

/**
 * A copy of `after`, with a mark at each value that the library takes for equal to the one before, although its text
 * differs. CloudFormation stores 10 as text, so 10 and "10" are the same.
 */
const markHiddenChanges = (before: unknown, after: unknown): unknown => {
  if (Array.isArray(after)) return after.map((item, index) => markHiddenChanges(get(before, [index]), item));
  if (isObject(after)) return mapValues(after, (item, key) => markHiddenChanges(get(before, [key]), item));
  const isHidden = !isObject(before) && String(before) !== String(after) && Number(before) === Number(after);
  return isHidden ? `${MARK}${after}` : after;
};

/** Removes the marks from a result, in place. */
const removeMarks = (value: unknown, seen = new Set<unknown>()) => {
  if (!isObject(value) || seen.has(value)) return;
  seen.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && item.startsWith(MARK)) Reflect.set(value, key, item.slice(MARK.length));
    else removeMarks(item, seen);
  }
};

/**
 * Compares two templates. The library takes strings with the same numeric value for equal, such as "1" and "001", or ""
 * and "0". For an environment variable or a name they are not. It has to see these changes itself, because it also works
 * out which other resources a change replaces.
 */
export const diffTemplates = (before: object, after: object): TemplateDiff => {
  const diff = cloudformationDiff().diffTemplate(before, Object.assign({}, markHiddenChanges(before, after)));
  removeMarks(diff);
  return diff;
};
