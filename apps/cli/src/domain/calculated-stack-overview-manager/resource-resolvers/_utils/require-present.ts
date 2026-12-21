import { UnexpectedError } from '@utils/errors';

/**
 * Returns a value that the surrounding resolver logic guarantees is present, but that the types cannot prove.
 *
 * If the guarantee is ever broken, this throws an error that names the missing value, instead of letting a later line
 * crash with a bare `TypeError` or write the text "undefined" into the template.
 */
export const requirePresent = <T>(value: T | null | undefined, description: string): T => {
  if (value === undefined || value === null) {
    throw new UnexpectedError({
      customMessage: `Stacktape could not build the stack template: ${description} is missing.`
    });
  }
  return value;
};
