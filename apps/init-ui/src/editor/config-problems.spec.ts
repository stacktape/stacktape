import { describe, expect, it } from 'bun:test';
import { closest, plainMessage, shownProblems } from './config-problems';

describe('what the editor says, in plain words', () => {
  it('turns a list of everything allowed into the one that was meant', () => {
    const types = ['web-service', 'worker-service', 'relational-database', 'bucket', 'nextjs-web', 'redis-cluster'];
    const message = `Value is not accepted. Valid values: ${[...types, 'bastion'].map((type) => `"${type}"`).join(', ')}.`;
    expect(plainMessage(message, 'relational-databse')).toBe(
      "relational-databse isn't allowed here. Did you mean relational-database?"
    );
    expect(plainMessage(message, 'zzz')).toBe("zzz isn't allowed here. Press Ctrl+Space to see valid values.");
    expect(plainMessage('Value is not accepted. Valid values: "gp2", "gp3".', '"ssd-fast"')).toBe(
      "ssd-fast isn't allowed here. Use one of: gp2, gp3."
    );
  });

  it('names the property', () => {
    expect(plainMessage('Property instanceSizee is not allowed.', '')).toBe(
      "instanceSizee isn't a valid property here."
    );
    expect(plainMessage('Missing property "type".', '')).toBe('type is required.');
  });

  it('finds no meaning where there is none', () => {
    expect(closest('abc', ['relational-database'])).toBeUndefined();
  });
});

describe('the problems of a file', () => {
  it('says each line once, what a deploy refuses over what the editor says, in the order of the file', () => {
    expect(
      shownProblems(
        [{ message: "relational-databse isn't a resource type.", hint: 'Did you mean relational-database?', line: 4 }],
        [
          { line: 4, message: 'Value is not accepted.', isError: true },
          { line: 2, message: 'Incorrect type.', isError: true }
        ],
        { isBlocked: true }
      )
    ).toEqual([
      {
        line: 4,
        message: "relational-databse isn't a resource type. Did you mean relational-database?",
        isBlocking: true
      },
      { line: 2, message: 'Incorrect type.', isBlocking: true }
    ]);
  });

  it('blocks nothing on what only the editor says about a file that works', () => {
    expect(
      shownProblems([], [{ line: 1, message: 'Cannot find name process.', isError: true }], { isBlocked: false })
    ).toEqual([{ line: 1, message: 'Cannot find name process.', isBlocking: false }]);
  });

  it('does not say what is missing once it has said what was misspelled', () => {
    expect(
      shownProblems(
        [{ message: "instanceSizee isn't a valid property here.", hint: 'Did you mean instanceSize?', line: 14 }],
        [{ line: 13, message: 'instanceSize is required.', isError: false }],
        { isBlocked: true }
      )
    ).toHaveLength(1);
  });

  it('says only that a file does not parse while it does not', () => {
    expect(
      shownProblems(
        [{ message: 'Flow sequence is not closed.', line: 5 }],
        [{ line: 3, message: 'x', isError: true }],
        {
          isBlocked: true,
          isUnreadable: true
        }
      )
    ).toEqual([{ line: 5, message: 'Flow sequence is not closed.', isBlocking: true }]);
  });
});
